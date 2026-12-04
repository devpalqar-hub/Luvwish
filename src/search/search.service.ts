import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AUTOCOMPLETE_TYPES, AutocompleteQueryDto, AutocompleteType } from './dto/autocomplete-query.dto';

@Injectable()
export class SearchService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Rank a text match: exact > prefix > word-prefix > contains > no match.
   * MySQL collation is case-insensitive, so compare in lowercase here too.
   */
  private score(text: string | null | undefined, q: string): number {
    if (!text) return 0;
    const t = text.toLowerCase();
    if (t === q) return 100;
    if (t.startsWith(q)) return 80;
    if (t.split(/[\s\-_/,.]+/).some((w) => w.startsWith(q))) return 60;
    if (t.includes(q)) return 40;
    return 0;
  }

  private rank<T>(items: T[], scoreFn: (item: T) => number, limit: number): T[] {
    return items
      .map((item) => ({ item, s: scoreFn(item) }))
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map(({ item }) => item);
  }

  async autocomplete(query: AutocompleteQueryDto) {
    const q = query.q.trim();
    const ql = q.toLowerCase();
    const limit = query.limit ?? 5;
    const types: AutocompleteType[] = query.types?.length ? query.types : [...AUTOCOMPLETE_TYPES];
    // Fetch more than needed so in-memory ranking can surface the best matches.
    const fetchSize = limit * 4;

    const [products, categories, subCategories] = await Promise.all([
      types.includes('product') ? this.searchProducts(q, fetchSize) : Promise.resolve([]),
      types.includes('category') ? this.searchCategories(q, fetchSize) : Promise.resolve([]),
      types.includes('subcategory') ? this.searchSubCategories(q, fetchSize) : Promise.resolve([]),
    ]);

    const rankedProducts = this.rank(
      products,
      (p) =>
        Math.max(
          this.score(p.name, ql) * 1.0,
          this.score(p.subCategory?.name, ql) * 0.5,
          this.score(p.subCategory?.category?.name, ql) * 0.4,
          ...p.variations.map((v) => Math.max(this.score(v.variationName, ql), this.score(v.sku, ql)) * 0.6),
          this.score(p.description, ql) * 0.3,
        ) + (p.isFeatured ? 1 : 0),
      limit,
    ).map((p) => ({
      id: p.id,
      type: 'product' as const,
      name: p.name,
      image: p.images[0]?.url ?? null,
      discountedPrice: p.discountedPrice,
      actualPrice: p.actualPrice,
      isStock: p.isStock,
      matchedIn: this.matchedFields(p, ql),
      subCategory: p.subCategory
        ? { id: p.subCategory.id, name: p.subCategory.name, slug: p.subCategory.slug }
        : null,
      category: p.subCategory?.category
        ? {
            id: p.subCategory.category.id,
            name: p.subCategory.category.name,
            slug: p.subCategory.category.slug,
          }
        : null,
    }));

    const rankedCategories = this.rank(
      categories,
      (c) => Math.max(this.score(c.name, ql), this.score(c.slug, ql) * 0.8, this.score(c.description, ql) * 0.3),
      limit,
    ).map((c) => ({ ...c, type: 'category' as const }));

    const rankedSubCategories = this.rank(
      subCategories,
      (s) =>
        Math.max(
          this.score(s.name, ql),
          this.score(s.slug, ql) * 0.8,
          this.score(s.category?.name, ql) * 0.5,
          this.score(s.description, ql) * 0.3,
        ),
      limit,
    ).map((s) => ({ ...s, type: 'subcategory' as const }));

    // Flat list of unique text suggestions (for a simple dropdown).
    const suggestions = Array.from(
      new Set([
        ...rankedCategories.map((c) => c.name),
        ...rankedSubCategories.map((s) => s.name),
        ...rankedProducts.map((p) => p.name),
      ]),
    ).slice(0, limit * 2);

    return {
      query: q,
      suggestions,
      products: rankedProducts,
      categories: rankedCategories,
      subCategories: rankedSubCategories,
      total: rankedProducts.length + rankedCategories.length + rankedSubCategories.length,
    };
  }

  private matchedFields(
    p: Awaited<ReturnType<SearchService['searchProducts']>>[number],
    ql: string,
  ): string[] {
    const fields: string[] = [];
    if (this.score(p.name, ql)) fields.push('name');
    if (this.score(p.description, ql)) fields.push('description');
    if (p.variations.some((v) => this.score(v.variationName, ql) || this.score(v.sku, ql))) fields.push('variation');
    if (this.score(p.subCategory?.name, ql)) fields.push('subCategory');
    if (this.score(p.subCategory?.category?.name, ql)) fields.push('category');
    return fields;
  }

  private searchProducts(q: string, take: number) {
    return this.prisma.product.findMany({
      where: {
        isActive: true,
        OR: [
          { name: { contains: q } },
          { description: { contains: q } },
          { variationTitle: { contains: q } },
          { variations: { some: { OR: [{ variationName: { contains: q } }, { sku: { contains: q } }] } } },
          { subCategory: { is: { isActive: true, name: { contains: q } } } },
          { subCategory: { is: { isActive: true, category: { isActive: true, name: { contains: q } } } } },
        ],
      },
      select: {
        id: true,
        name: true,
        description: true,
        discountedPrice: true,
        actualPrice: true,
        isStock: true,
        isFeatured: true,
        images: {
          select: { url: true },
          orderBy: [{ isMain: 'desc' }, { sortOrder: 'asc' }],
          take: 1,
        },
        variations: {
          where: { OR: [{ variationName: { contains: q } }, { sku: { contains: q } }] },
          select: { variationName: true, sku: true },
          take: 3,
        },
        subCategory: {
          select: {
            id: true,
            name: true,
            slug: true,
            category: { select: { id: true, name: true, slug: true } },
          },
        },
      },
      orderBy: [{ isFeatured: 'desc' }, { createdAt: 'desc' }],
      take,
    });
  }

  private searchCategories(q: string, take: number) {
    return this.prisma.category.findMany({
      where: {
        isActive: true,
        OR: [{ name: { contains: q } }, { slug: { contains: q } }, { description: { contains: q } }],
      },
      select: { id: true, name: true, slug: true, image: true, description: true },
      take,
    });
  }

  private searchSubCategories(q: string, take: number) {
    return this.prisma.subCategory.findMany({
      where: {
        isActive: true,
        category: { isActive: true },
        OR: [
          { name: { contains: q } },
          { slug: { contains: q } },
          { description: { contains: q } },
          { category: { name: { contains: q } } },
        ],
      },
      select: {
        id: true,
        name: true,
        slug: true,
        image: true,
        description: true,
        category: { select: { id: true, name: true, slug: true } },
      },
      take,
    });
  }
}
