import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { S3Service } from '../s3/s3.service';
import {
  CreateProductDto,
  CreateProductImageDto,
} from './dto/create-product.dto';
import { PaginationDto } from 'src/pagination/dto/pagination.dto';
import { PaginationResponseDto } from 'src/pagination/pagination-response.dto';
import { UpdateProductDto } from './dto/update-product.dto';
import { SearchFilterDto } from 'src/pagination/dto/search-filter.dto';
import { UpdateStockDto } from './dto/update-stock.dto';
import { ToggleFeaturedDto } from './dto/toggle-featured.dto';
import {
  AdminProductFilterDto,
  StockStatus,
} from './dto/admin-product-filter.dto';
import {
  AdminProductListResponseDto,
  AdminProductItemDto,
} from './dto/admin-product-response.dto';
import { generateSKU } from '../common/utility/utils';
import { UpdateProductVariationDto } from './dto/update-product-variation.dto';
import { Prisma } from '@prisma/client';
import { FirebaseSender } from 'src/firebase/firebase.sender';

@Injectable()
export class ProductsService {
  private readonly logger = new Logger(ProductsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly s3Service: S3Service,
    private readonly firebaseSender: FirebaseSender,
  ) { }

  private async prepareProductImages(
    imageFiles?: Express.Multer.File[],
    providedImages?: CreateProductImageDto[],
    folder = 'products',
    altPrefix = 'Product image',
  ) {
    const files = imageFiles ?? [];
    if (files.length > 10) {
      throw new BadRequestException('A maximum of 10 product images can be uploaded');
    }

    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > 50 * 1024 * 1024) {
      throw new BadRequestException('Total product image size must not exceed 50MB');
    }

    let uploadedImages: {
      url: string;
      key: string;
      altText: string;
      isMain: boolean;
      sortOrder: number;
    }[] = [];

    if (files.length > 0) {
      const uploadResults = await this.s3Service.uploadMultipleFiles(
        files,
        folder,
      );
      uploadedImages = uploadResults.map((result, index) => ({
        url: result.url,
        key: result.key,
        altText: `${altPrefix} ${index + 1}`,
        isMain: index === 0, // First image is main
        sortOrder: index,
      }));
    }

    // Merge uploaded images with provided image URLs (if any)
    const allImages = [...uploadedImages, ...(providedImages || [])];
    const uploadedKeys = uploadedImages.map((img) => img.key);

    return { allImages, uploadedKeys };
  }

  private normalizeVariationImages<T extends { images?: unknown }>(
    variations: T[],
  ): (Omit<T, 'images'> & { images: string[] })[] {
    return variations.map((variation) => ({
      ...variation,
      images: Array.isArray(variation.images)
        ? (variation.images as string[])
        : [],
    }));
  }

  private resolveVariationImageInputs(
    existingVariations: { id: string; images: unknown }[],
    dto: UpdateProductDto,
    variationImageFiles?: {
      flat: Express.Multer.File[];
      keyed: Record<string, Express.Multer.File[]>;
    },
  ) {
    const existingById = new Map(existingVariations.map((v) => [v.id, v]));
    const filesByVariationId = new Map<string, Express.Multer.File[]>();
    const providedImagesByVariationId = new Map<string, string[]>();

    const appendFiles = (variationId: string, files: Express.Multer.File[]) => {
      if (!files.length) return;
      const existing = filesByVariationId.get(variationId) ?? [];
      filesByVariationId.set(variationId, [...existing, ...files]);
    };

    for (const v of dto.variations ?? []) {
      if (!existingById.has(v.id)) {
        throw new BadRequestException(`Invalid variation ${v.id}`);
      }
      if (v.images !== undefined) {
        providedImagesByVariationId.set(v.id, v.images);
      }
    }

    for (const [key, files] of Object.entries(variationImageFiles?.keyed ?? {})) {
      if (/^\d+$/.test(key)) {
        const target = dto.variations?.[Number(key)];
        if (!target) {
          throw new BadRequestException(
            `Variation index ${key} does not match any entry in variations`,
          );
        }
        appendFiles(target.id, files);
      } else {
        if (!existingById.has(key)) {
          throw new BadRequestException(`Invalid variation ${key}`);
        }
        appendFiles(key, files);
      }
    }

    const flatFiles = variationImageFiles?.flat ?? [];
    if (flatFiles.length > 0) {
      if (!dto.variations?.length) {
        throw new BadRequestException(
          'Provide variations (or use variationImages[<variationId>]) when uploading variation images',
        );
      }

      const hasExplicitCounts = dto.variations.some(
        (v) => v.imageCount !== undefined,
      );

      if (hasExplicitCounts) {
        let cursor = 0;
        for (const v of dto.variations) {
          const count = v.imageCount ?? 0;
          if (count > 0) {
            appendFiles(v.id, flatFiles.slice(cursor, cursor + count));
            cursor += count;
          }
        }
        if (cursor !== flatFiles.length) {
          throw new BadRequestException(
            `Total variation imageCount (${cursor}) must match uploaded variationImages count (${flatFiles.length})`,
          );
        }
      } else if (dto.variations.length === 1) {
        appendFiles(dto.variations[0].id, flatFiles);
      } else {
        throw new BadRequestException(
          'When updating multiple variations with variationImages, specify imageCount on each variation or use variationImages[<variationId>]',
        );
      }
    }

    const targetVariationIds = Array.from(
      new Set([
        ...filesByVariationId.keys(),
        ...providedImagesByVariationId.keys(),
      ]),
    );

    return {
      existingById,
      filesByVariationId,
      providedImagesByVariationId,
      targetVariationIds,
    };
  }

  // 🔹 Create product with file upload and product data
  async createWithUpload(
    createProductDto: CreateProductDto,
    imageFiles?: Express.Multer.File[],
  ) {
    const { images, variations, subCategoryId, ...productData } = createProductDto;

    // Verify subCategoryId exists
    if (subCategoryId) {
      const subCategory = await this.prisma.subCategory.findUnique({
        where: { id: subCategoryId },
      });
      if (!subCategory) {
        throw new NotFoundException(
          `SubCategory with ID ${subCategoryId} not found`,
        );
      }
    }

    productData.actualPrice = Number(productData.actualPrice);
    productData.discountedPrice = Number(productData.discountedPrice);
    productData.stockCount = Number(productData.stockCount);

    const { allImages } = await this.prepareProductImages(imageFiles, images);

    // Auto-generate SKUs for variations if not provided
    let processedVariations = variations;
    if (variations && variations.length > 0) {
      processedVariations = await Promise.all(
        variations.map(async (variation) => {
          let sku = variation.sku;

          // Generate SKU if not provided
          if (!sku) {
            sku = generateSKU(productData.name, variation.variationName);

            // Ensure uniqueness with retry logic
            let existingVariation = await this.prisma.productVariation.findUnique({
              where: { sku },
            });

            let retryCount = 0;
            while (existingVariation && retryCount < 5) {
              sku = generateSKU(productData.name, variation.variationName);
              existingVariation = await this.prisma.productVariation.findUnique({
                where: { sku },
              });
              retryCount++;
            }

            if (existingVariation) {
              throw new ConflictException(
                `Unable to generate unique SKU for variation ${variation.variationName}`,
              );
            }
          }

          return { ...variation, sku };
        }),
      );

      // Check for duplicate SKUs in the processed variations array
      const skus = processedVariations.map((v) => v.sku);
      const uniqueSkus = new Set(skus);
      if (uniqueSkus.size !== skus.length) {
        throw new ConflictException('Duplicate SKUs found in variations');
      }

      // Check if any SKU already exists in the database
      const existingVariation = await this.prisma.productVariation.findFirst({
        where: {
          sku: {
            in: skus,
          },
        },
      });

      if (existingVariation) {
        throw new ConflictException(
          `Product variation with SKU ${existingVariation.sku} already exists`,
        );
      }
    }
    // --------------------------------------------------
    // VALIDATE PRODUCT STOCK vs VARIATION STOCK
    // --------------------------------------------------
    // if (variations && variations.length > 0) {

    //   const totalVariationStock = variations.reduce(
    //     (sum, v) => sum + Number(v.stockCount || 0),
    //     0,
    //   );

    //   const baseStock = Number(productData.stockCount || 0);

    //   // Save total stock into product table
    //   productData.stockCount = baseStock + totalVariationStock;
    // }

    // --------------------------------------------------
    // DERIVE PRODUCT STOCK FROM VARIATIONS (IF PRESENT)
    // --------------------------------------------------
    if (processedVariations && processedVariations.length > 0) {

      const totalVariationStock = processedVariations.reduce(
        (sum, v) => sum + Number(v.stockCount || 0),
        0,
      );

      // Ignore request body product stock when variations exist
      productData.stockCount = totalVariationStock;

    } else {

      // No variations → use request body value
      productData.stockCount = Number(productData.stockCount || 0);
    }

    const createdProduct = await this.prisma.product.create({
      data: {
        ...productData,
        ...(subCategoryId ? { subCategory: { connect: { id: subCategoryId } } } : {}),
        images: allImages.length
          ? {
            create: allImages.map((img) => ({
              url: img.url,
              altText: img.altText,
              isMain: img.isMain ?? false,
              sortOrder: img.sortOrder ?? 0,
            })),
          }
          : undefined,
        variations: processedVariations?.length
          ? {
            create: processedVariations.map((variation) => ({
              variationName: variation.variationName,
              sku: variation.sku,
              actualPrice: variation.actualPrice,
              discountedPrice: variation.discountedPrice,
              stockCount: variation.stockCount,
              isAvailable: variation.isAvailable ?? true,
                          variationType: (variation.variationType as any) ?? 'size',
                          attributes: variation.attributes ?? null,
              images: variation.images ?? [],
            })),
          }
          : undefined,
      },
      include: {
        images: true,
        subCategory: {
          include: {
            category: true,
          },
        },
        variations: true,
      },
    });


    const adminTokens = await this.prisma.adminProfile.findMany({
      where: {
        fcmToken: { not: null },
      },
      select: {
        fcmToken: true,
      },
    });
    console.log("tokens", adminTokens)
    const tokens = adminTokens
      .map(a => a.fcmToken)
      .filter(Boolean);


    const title = '🆕 New Product Added';
    const body = `${createdProduct.name} has been added to the catalog`;
    // 🔔 SEND ADMIN NOTIFICATION (NON-BLOCKING)
    (async () => {
      try {
        const adminTokens = await this.prisma.adminProfile.findMany({
          where: {
            fcmToken: { not: null },
          },
          select: {
            fcmToken: true,
          },
        });
        const tokens = adminTokens
          .map(a => a.fcmToken)
          .filter(Boolean);

        if (tokens.length > 0) {
          await this.firebaseSender.sendPushMultiple(
            tokens,
            '🆕 New Product Live',
            `${createdProduct.name} is now available in the catalog.`,
          );
        }
      } catch (error) {
        // ❗ Do NOT throw — product is already created
        console.error('Admin notification failed:', error);
      }
    })();
    return createdProduct;

  }

  // 🔹 Create product with image URLs only (backward compatibility)
  async create(createProductDto: CreateProductDto) {
    return this.createWithUpload(createProductDto);
  }

  async findAll(query: SearchFilterDto, userId?: string) {
    let customerProfileId: string | undefined;

    if (userId) {
      const customerProfile = await this.prisma.customerProfile.findUnique({
        where: { userId },
      });
      customerProfileId = customerProfile?.id;
    }

    const {
      search,
      limit = 10,
      page = 1,
      minPrice,
      maxPrice,
      categoryId,
      subCategoryId,
      isFeatured,
      isStock,
      isActive
    } = query;

    const skip = (page - 1) * limit;

    const where: any = {
      AND: [
        { isActive: isActive },
        {
          subCategory: {
            is: {
              isActive: true,
              category: {
                isActive: true,
              },
            },
          },
        },
        search
          ? {
            OR: [
              { name: { contains: search, } },
              { description: { contains: search, } },
              {
                subCategory: {
                  is: {
                    name: { contains: search, },
                  },
                },
              },
              {
                subCategory: {
                  is: {
                    category: {
                      is: {
                        name: { contains: search, },
                      },
                    },
                  },
                },
              },
            ],
          }
          : {},
        minPrice ? { discountedPrice: { gte: minPrice } } : {},
        maxPrice ? { discountedPrice: { lte: maxPrice } } : {},
        subCategoryId ? { subCategoryId } : {},
        categoryId
          ? {
            subCategory: {
              is: {
                categoryId,
              },
            },
          }
          : {},
        isFeatured !== undefined ? { isFeatured } : {},
        isStock !== undefined ? { isStock } : {},
      ].filter((condition) => Object.keys(condition).length > 0),
    };


    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: {
          images: true,
          subCategory: {
            include: {
              category: true,
            },
          },
          variations: true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.product.count({ where }),
    ]);

    // -------------------------
    // Wishlist flag
    // -------------------------
    let productsWithFlags = products.map((p) => ({
      ...p,
      is_wishlisted: false,
      is_in_cart: false,
    }));

    if (customerProfileId) {
      const [wishlist, cartItems] = await Promise.all([
        this.prisma.wishlist.findMany({
          where: {
            customerProfileId,
            productId: { in: products.map((p) => p.id) },
          },
          select: { productId: true },
        }),
        this.prisma.cartItem.findMany({
          where: {
            customerProfileId,
            productId: { in: products.map((p) => p.id) },
          },
          select: { productId: true },
        }),
      ]);

      const wishlistedIds = new Set(wishlist.map((w) => w.productId));
      const cartProductIds = new Set(cartItems.map((c) => c.productId));

      productsWithFlags = products.map((p) => ({
        ...p,
        is_wishlisted: wishlistedIds.has(p.id),
        is_in_cart: cartProductIds.has(p.id),
      }));
    }

    return new PaginationResponseDto(
      productsWithFlags,
      total,
      page,
      limit,
    );
  }


  async findOne(id: string, userId?: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: {
        images: true,
        subCategory: {
          include: {
            category: true,
          },
        },
        variations: true,
        reviews: {
          include: {
            images: true,
            customerProfile: {
              select: {
                name: true,
                profilePicture: true,
              },
            },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!product) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }

    // -------------------------
    // Review statistics
    // -------------------------
    const reviewStats = {
      totalReviews: product.reviews.length,
      averageRating:
        product.reviews.length > 0
          ? product.reviews.reduce((s, r) => s + r.rating, 0) /
          product.reviews.length
          : 0,
      ratingDistribution: {
        5: product.reviews.filter((r) => r.rating === 5).length,
        4: product.reviews.filter((r) => r.rating === 4).length,
        3: product.reviews.filter((r) => r.rating === 3).length,
        2: product.reviews.filter((r) => r.rating === 2).length,
        1: product.reviews.filter((r) => r.rating === 1).length,
      },
    };

    // -------------------------
    // Optional flags
    // -------------------------
    let is_wishlisted = false;
    let is_in_cart = false;

    if (userId) {
      const customerProfile = await this.prisma.customerProfile.findUnique({
        where: { userId },
      });

      if (customerProfile) {
        const [wishlistItem, cartItem] = await Promise.all([
          this.prisma.wishlist.findFirst({
            where: {
              customerProfileId: customerProfile.id,
              productId: id,
            },
          }),
          this.prisma.cartItem.findFirst({
            where: {
              customerProfileId: customerProfile.id,
              productId: id,
            },
          }),
        ]);

        is_wishlisted = !!wishlistItem;
        is_in_cart = !!cartItem;
      }
    }

    return {
      ...product,
      variations: this.normalizeVariationImages(product.variations),
      is_wishlisted,
      is_in_cart,
      reviewStats,
    };
  }


  async updateProduct(
    productId: string,
    dto: UpdateProductDto,
    imageFiles?: Express.Multer.File[],
    variationImageFiles?: {
      flat: Express.Multer.File[];
      keyed: Record<string, Express.Multer.File[]>;
    },
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
        variations: true,
      },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const {
      existingById,
      filesByVariationId,
      providedImagesByVariationId,
      targetVariationIds,
    } = this.resolveVariationImageInputs(
      product.variations,
      dto,
      variationImageFiles,
    );

    const allUploadedKeys: string[] = [];
    const urlsToDeleteFromS3: string[] = [];

    try {
      const productImagePlan = await this.prepareProductImages(
        imageFiles,
        dto.images,
        'products',
        'Product image',
      );
      allUploadedKeys.push(...productImagePlan.uploadedKeys);

      const hasNewProductImages = productImagePlan.allImages.length > 0;
      if (hasNewProductImages) {
        const newProductUrls = new Set(
          productImagePlan.allImages.map((img) => img.url),
        );
        urlsToDeleteFromS3.push(
          ...product.images
            .map((img) => img.url)
            .filter((url) => !newProductUrls.has(url)),
        );
      }

      const variationImagesMap = new Map<string, string[]>();

      for (const variationId of targetVariationIds) {
        const vFiles = filesByVariationId.get(variationId);
        const vPlan = await this.prepareProductImages(
          vFiles,
          undefined,
          'products/variations',
          'Variation image',
        );
        allUploadedKeys.push(...vPlan.uploadedKeys);

        const uploadedUrls = vPlan.allImages.map((img) => img.url);
        const providedUrls = providedImagesByVariationId.get(variationId) ?? [];
        const newVariationUrls = [...uploadedUrls, ...providedUrls];
        variationImagesMap.set(variationId, newVariationUrls);

        const existingVariation = existingById.get(variationId)!;
        const oldVariationUrls = Array.isArray(existingVariation.images)
          ? (existingVariation.images as string[])
          : [];
        const newVariationUrlSet = new Set(newVariationUrls);
        urlsToDeleteFromS3.push(
          ...oldVariationUrls.filter((url) => !newVariationUrlSet.has(url)),
        );
      }

      await this.prisma.$transaction(async (tx) => {
        const updateData: any = {};

        if (dto.name !== undefined) updateData.name = dto.name;
        if (dto.discountedPrice !== undefined) updateData.discountedPrice = dto.discountedPrice;
        if (dto.actualPrice !== undefined) updateData.actualPrice = dto.actualPrice;
        if (dto.stockCount !== undefined) updateData.stockCount = dto.stockCount;
        if (dto.description !== undefined) updateData.description = dto.description;
        if (dto.variationTitle !== undefined) updateData.variationTitle = dto.variationTitle;
        if (dto.sizeChart !== undefined) updateData.sizeChart = dto.sizeChart;

        // ✅ Correct boolean handling
        if (dto.isActive !== undefined) updateData.isActive = dto.isActive;
        if (dto.isFeatured !== undefined) updateData.isFeatured = dto.isFeatured;

        if (dto.subCategoryId !== undefined) {
          updateData.subCategory = {
            connect: { id: dto.subCategoryId },
          };
        }

        if (Object.keys(updateData).length > 0) {
          await tx.product.update({
            where: { id: productId },
            data: updateData,
          });
        }

        /* ============================
           VARIATIONS UPDATE
           ============================ */

        const updatedVariationIds = new Set<string>();
        if (dto.variations?.length) {
          for (const v of dto.variations) {
            updatedVariationIds.add(v.id);
            const resolvedImages = variationImagesMap.get(v.id);

            await tx.productVariation.update({
              where: { id: v.id },
              data: {
                ...(v.variationName !== undefined && { variationName: v.variationName }),
                ...(resolvedImages !== undefined && { images: resolvedImages }),
                ...(v.sku !== undefined && { sku: v.sku }),
                ...(v.actualPrice !== undefined && { actualPrice: v.actualPrice }),
                ...(v.discountedPrice !== undefined && { discountedPrice: v.discountedPrice }),
                ...(v.stockCount !== undefined && { stockCount: v.stockCount }),
                ...(v.isAvailable !== undefined && { isAvailable: v.isAvailable }),
                ...(v.variationType !== undefined && { variationType: v.variationType as any }),
                ...(v.attributes !== undefined && { attributes: v.attributes }),
              },
            });
          }
        }

        // Handle keyed variation image uploads for variations not included in dto.variations
        for (const [variationId, newImages] of variationImagesMap.entries()) {
          if (!updatedVariationIds.has(variationId)) {
            await tx.productVariation.update({
              where: { id: variationId },
              data: { images: newImages },
            });
          }
        }

        /* ============================
           IMAGES UPDATE
           ============================ */

        if (hasNewProductImages) {
          await tx.productImage.deleteMany({
            where: { productId },
          });

          await tx.productImage.createMany({
            data: productImagePlan.allImages.map((img) => ({
              productId,
              url: img.url,
              altText: img.altText,
              isMain: img.isMain ?? false,
              sortOrder: img.sortOrder ?? 0,
            })),
          });
        }
      });
    } catch (error) {
      if (allUploadedKeys.length > 0) {
        await this.s3Service
          .deleteMultipleFiles(allUploadedKeys)
          .catch((cleanupErr) =>
            this.logger.warn(
              `Failed to rollback newly uploaded S3 files after error: ${cleanupErr.message}`,
            ),
          );
      }
      throw error;
    }

    if (urlsToDeleteFromS3.length > 0) {
      await this.s3Service
        .deleteMultipleFilesByUrls(urlsToDeleteFromS3)
        .catch((cleanupErr) =>
          this.logger.warn(
            `Failed to delete replaced S3 image(s) for product ${productId}: ${cleanupErr.message}`,
          ),
        );
    }

    const fullProduct = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        subCategory: { select: { id: true, name: true, slug: true } },
        variations: { orderBy: { createdAt: 'asc' } },
        images: { orderBy: { sortOrder: 'asc' } },
      },
    });

    return {
      success: true,
      data: fullProduct
        ? {
            ...fullProduct,
            variations: this.normalizeVariationImages(fullProduct.variations),
          }
        : fullProduct,
    };
  }




  // // 🔹 Update product with file upload
  // async updateWithUpload(
  //   id: string,
  //   updateProductDto: UpdateProductDto,
  //   imageFiles?: Express.Multer.File[],
  // ) {
  //   const { images, variations, ...productData } = updateProductDto;

  //   // Get product name for SKU generation
  //   const product = await this.prisma.product.findUnique({
  //     where: { id },
  //     select: { name: true },
  //   });

  //   if (!product) {
  //     throw new NotFoundException(`Product with ID ${id} not found`);
  //   }

  //   const productName = productData.name || product.name;

  //   // Upload new images to S3 if files are provided
  //   let uploadedImages = [];
  //   if (imageFiles && imageFiles.length > 0) {
  //     const uploadResults = await this.s3Service.uploadMultipleFiles(
  //       imageFiles,
  //       'products',
  //     );
  //     uploadedImages = uploadResults.map((result, index) => ({
  //       url: result.url,
  //       altText: `Product image ${index + 1}`,
  //       isMain: index === 0,
  //       sortOrder: index,
  //     }));
  //   }

  //   // Merge uploaded images with provided image URLs
  //   const allImages = [...uploadedImages, ...(images || [])];

  //   // Auto-generate SKUs for variations if not provided
  //   let processedVariations = variations;
  //   if (variations && variations.length > 0) {
  //     processedVariations = await Promise.all(
  //       variations.map(async (variation) => {
  //         let sku = variation.sku;

  //         // Generate SKU if not provided
  //         if (!sku) {
  //           sku = generateSKU(productName, variation.variationName);

  //           // Ensure uniqueness with retry logic
  //           let existingVariation = await this.prisma.productVariation.findUnique({
  //             where: { sku },
  //           });

  //           let retryCount = 0;
  //           while (existingVariation && retryCount < 5) {
  //             sku = generateSKU(productName, variation.variationName);
  //             existingVariation = await this.prisma.productVariation.findUnique({
  //               where: { sku },
  //             });
  //             retryCount++;
  //           }

  //           if (existingVariation) {
  //             throw new ConflictException(
  //               `Unable to generate unique SKU for variation ${variation.variationName}`,
  //             );
  //           }
  //         }

  //         return { ...variation, sku };
  //       }),
  //     );
  //   }

  //   return this.prisma.product.update({
  //     where: { id },
  //     data: {
  //       ...productData,
  //       ...(allImages.length > 0
  //         ? {
  //           images: {
  //             deleteMany: {}, // remove old images
  //             create: allImages.map((img) => ({
  //               url: img.url,
  //               altText: img.altText,
  //               isMain: img.isMain ?? false,
  //               sortOrder: img.sortOrder ?? 0,
  //             })),
  //           },
  //         }
  //         : {}),
  //       ...(processedVariations && processedVariations.length > 0
  //         ? {
  //           variations: {
  //             deleteMany: {}, // remove old variations
  //             create: processedVariations.map((variation) => ({
  //               variationName: variation.variationName,
  //               sku: variation.sku,
  //               price: variation.price,
  //               stockCount: variation.stockCount,
  //               isAvailable: variation.isAvailable ?? true,
  //             })),
  //           },
  //         }
  //         : {}),
  //     },
  //     include: {
  //       images: true,
  //       subCategory: {
  //         include: {
  //           category: true,
  //         },
  //       },
  //       variations: true,
  //     },
  //   });
  // }

  // // 🔹 Update product with image URLs only (backward compatibility)
  // async update(id: string, updateProductDto: UpdateProductDto) {
  //   return this.updateWithUpload(id, updateProductDto);
  // }

  // 🔹 Delete product
  async remove(id: string) {
    if (!(await this.prisma.product.findUnique({ where: { id } }))) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }
    return this.prisma.product.update({ where: { id }, data: { isActive: false } });
  }

  async getRelatedProducts(productId: string, customerProfileId?: string) {
    // 1. Get the product by ID
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, name: true },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // 2. Find related products
    const relatedProducts = await this.prisma.product.findMany({
      where: {
        AND: [
          { id: { not: product.id } },
          {
            OR: [
              { name: { contains: product.name.split(' ')[0].toLowerCase() } },
            ],
          },
        ],
      },
      include: {
        images: true,
        subCategory: {
          include: {
            category: true,
          },
        },
        variations: true,
      },
      take: 10, // limit related products
    });

    // 3. Add is_wishlisted field
    let productsWithWishlist = relatedProducts;
    if (customerProfileId) {
      const wishlist = await this.prisma.wishlist.findMany({
        where: {
          customerProfileId,
          productId: { in: relatedProducts.map((p) => p.id) },
        },
        select: { productId: true },
      });
      const wishlistedIds = new Set(wishlist.map((w) => w.productId));

      productsWithWishlist = relatedProducts.map((p) => ({
        ...p,
        is_wishlisted: wishlistedIds.has(p.id),
      }));
    } else {
      productsWithWishlist = relatedProducts.map((p) => ({
        ...p,
        is_wishlisted: false,
      }));
    }

    return productsWithWishlist;
  }

  async updateStock(dto: UpdateStockDto) {
    const product = await this.prisma.product.findUnique({
      where: { id: dto.productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return this.prisma.product.update({
      where: { id: dto.productId },
      data: { stockCount: product.stockCount + dto.quantity },
      select: {
        id: true,
        name: true,
        stockCount: true,
        updatedAt: true,
      },
    });
  }

  async getFeaturedProducts(query: SearchFilterDto, userId?: string) {
    let customerProfileId: string | undefined;

    if (userId) {
      const customerProfile = await this.prisma.customerProfile.findUnique({
        where: { userId },
        select: { id: true },
      });
      customerProfileId = customerProfile?.id;
    }

    const {
      limit = 10,
      page = 1,
      categoryId,
      subCategoryId,
    } = query;

    const take = Number(limit);
    const skip = (Number(page) - 1) * take;

    const where: Prisma.ProductWhereInput = {
      isFeatured: true,
      isActive: true,
      subCategory: {
        isActive: true,
        category: {
          isActive: true,
          ...(categoryId && { id: categoryId }),
        },
      },
      ...(subCategoryId && { subCategoryId }),
    };

    const [products, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        include: {
          images: true,
          subCategory: {
            include: {
              category: true,
            },
          },
          variations: true,
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take,
      }),
      this.prisma.product.count({ where }),
    ]);

    let productsWithWishlist;

    if (customerProfileId && products.length > 0) {
      const wishlist = await this.prisma.wishlist.findMany({
        where: {
          customerProfileId,
          productId: { in: products.map((p) => p.id) },
        },
        select: { productId: true },
      });

      const wishlistedIds = new Set(wishlist.map((w) => w.productId));

      productsWithWishlist = products.map((p) => ({
        ...p,
        is_wishlisted: wishlistedIds.has(p.id),
      }));
    } else {
      productsWithWishlist = products.map((p) => ({
        ...p,
        is_wishlisted: false,
      }));
    }

    return new PaginationResponseDto(
      productsWithWishlist,
      total,
      Number(page),
      take,
    );
  }

  async toggleFeatured(id: string, dto: ToggleFeaturedDto) {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException(`Product with ID ${id} not found`);
    }

    return this.prisma.product.update({
      where: { id },
      data: { isFeatured: dto.isFeatured },
      include: {
        images: true,
        subCategory: {
          include: {
            category: true,
          },
        },
        variations: true,
      },
    });
  }

  // 🔹 Admin: Get all products with filters (includes variations as separate items)
  async getAdminProducts(
    query: AdminProductFilterDto,
  ): Promise<AdminProductListResponseDto> {
    const { search, subCategoryId, stockStatus, page = '1', limit = '10' } = query;
    const pageNum = parseInt(page, 10);
    const limitNum = parseInt(limit, 10);
    const skip = (pageNum - 1) * limitNum;

    // Build where clause for products
    const where: any = {};

    if (search) {
      where.name = {
        contains: search,
      };
    }

    if (subCategoryId) {
      where.subCategoryId = subCategoryId;
    }

    // Fetch products with variations
    const products = await this.prisma.product.findMany({
      where,
      include: {
        images: {
          orderBy: {
            sortOrder: 'asc',
          },
        },
        subCategory: true,
        variations: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });

    // Transform products and variations into a flat list
    const productItems: AdminProductItemDto[] = [];

    for (const product of products) {
      const firstImage = product.images.find((img) => img.isMain)?.url ||
        product.images[0]?.url ||
        null;
      const images = product.images.map((img) => img.url);

      // If product has variations, list each variation as a separate item
      if (product.variations && product.variations.length > 0) {
        for (const variation of product.variations) {
          const stockCount = variation.stockCount;
          const varStockStatus = this.getStockStatus(stockCount, variation.isAvailable);

          const variationImages = Array.isArray(variation.images)
            ? (variation.images as string[])
            : [];

          // Apply stock status filter
          if (stockStatus && varStockStatus !== stockStatus) {
            continue;
          }

          productItems.push({
            id: product.id,
            productName: `${product.name} - ${variation.variationName}`,
            firstImage,
            images,
            variationImages,
            subCategory: product.subCategory?.name || null,
            stockPrice: Number(product.actualPrice),
            discountedPrice: Number(variation.discountedPrice),
            sku: variation.sku,
            isVariationProduct: true,
            variationId: variation.id,
            stockStatus: varStockStatus,
            stockCount,
          });
        }
      } else {
        // No variations, list the product itself
        const stockCount = product.stockCount;
        const prodStockStatus = this.getStockStatus(stockCount, product.isStock);

        // Apply stock status filter
        if (stockStatus && prodStockStatus !== stockStatus) {
          continue;
        }

        productItems.push({
          id: product.id,
          productName: product.name,
          firstImage,
          images,
          subCategory: product.subCategory?.name || null,
          stockPrice: Number(product.actualPrice),
          discountedPrice: Number(product.discountedPrice),
          sku: null,
          isVariationProduct: false,
          variationId: null,
          stockStatus: prodStockStatus,
          stockCount,
        });
      }
    }

    // Apply pagination to the flattened list
    const total = productItems.length;
    const paginatedItems = productItems.slice(skip, skip + limitNum);

    return {
      data: paginatedItems,
      total,
      page: pageNum,
      limit: limitNum,
      totalPages: Math.ceil(total / limitNum),
    };
  }

  // Helper method to determine stock status
  private getStockStatus(
    stockCount: number,
    isAvailable: boolean,
  ): 'in_stock' | 'out_of_stock' | 'low_stock' {
    if (!isAvailable || stockCount === 0) {
      return 'out_of_stock';
    }
    if (stockCount < 5) {
      return 'low_stock';
    }
    return 'in_stock';
  }
  async addProductImages(
    productId: string,
    images: {
      url: string;
      altText?: string;
      isMain?: boolean;
    }[] = [],
  ) {
    if (!images || images.length === 0) {
      throw new BadRequestException('At least one image is required');
    }

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    /** 1️⃣ Find current max sortOrder */
    const lastImage = await this.prisma.productImage.findFirst({
      where: { productId },
      orderBy: { sortOrder: 'desc' },
      select: { sortOrder: true },
    });

    let nextSortOrder = lastImage?.sortOrder ?? 0;

    /** 2️⃣ If any image isMain = true → unset others */
    const hasMainImage = images.some((img) => img.isMain === true);

    if (hasMainImage) {
      await this.prisma.productImage.updateMany({
        where: {
          productId,
          isMain: true,
        },
        data: { isMain: false },
      });
    }

    /** 3️⃣ Prepare image data */
    const galleryData = images.map((image) => {
      nextSortOrder += 1;

      return {
        productId,
        url: image.url,
        altText: image.altText ?? null,
        isMain: image.isMain ?? false,
        sortOrder: nextSortOrder,
      };
    });

    /** 4️⃣ Insert images */
    await this.prisma.productImage.createMany({
      data: galleryData,
    });

    /** 5️⃣ Return updated gallery */
    const productImages = await this.prisma.productImage.findMany({
      where: { productId },
      orderBy: { sortOrder: 'asc' },
      select: {
        id: true,
        url: true,
        altText: true,
        isMain: true,
        sortOrder: true,
      },
    });

    return {
      message: 'Product images uploaded successfully',
      data: productImages,
    };
  }



  async getProductImages(productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId }
    });

    if (!product) {
      throw new NotFoundException('Doula profile not found');
    }

    const images = await this.prisma.productImage.findMany({
      where: {
        productId: product.id,
      },
    });

    return {
      status: 'success',
      message: 'Product images fetched successfully',
      data: images,
    };
  }

  async deleteproductImage(productId: string, imageId: string) {
    const mess = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!mess) {
      throw new NotFoundException('Doula profile not found');
    }

    const image = await this.prisma.productImage.findUnique({
      where: { id: imageId },
    });

    if (!image || image.productId !== mess.id) {
      throw new NotFoundException('Image not found');
    }
    await this.s3Service.deleteFile(image.url);

    await this.prisma.productImage.delete({
      where: { id: imageId },
    });

    return {
      message: 'Product image deleted successfully',
    };
  }

  // GET ALL (optionally by productId)
  async getAllVariation(productId?: string) {
    return this.prisma.productVariation.findMany({
      where: productId ? { productId } : undefined,
      orderBy: { createdAt: 'desc' },
    });
  }

}

