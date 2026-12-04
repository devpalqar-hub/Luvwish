import {
  Injectable,
  NotFoundException,
  ConflictException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { S3Service } from '../s3/s3.service';
import { CreateProductDto } from './dto/create-product.dto';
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

    // Upload images to S3 if files are provided
    let uploadedImages = [];
    if (imageFiles && imageFiles.length > 0) {
      const uploadResults = await this.s3Service.uploadMultipleFiles(
        imageFiles,
        'products',
      );
      uploadedImages = uploadResults.map((result, index) => ({
        url: result.url,
        altText: `Product image ${index + 1}`,
        isMain: index === 0, // First image is main
        sortOrder: index,
      }));
    }

    // Merge uploaded images with provided image URLs (if any)
    const allImages = [...uploadedImages, ...(images || [])];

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
      is_wishlisted,
      is_in_cart,
      reviewStats,
    };
  }


  private resolveImagesToDelete(
    existingImages: {
      id: string;
      url: string;
      altText: string | null;
      isMain: boolean;
      sortOrder: number;
    }[],
    dto: UpdateProductDto,
    hasNewFiles: boolean,
  ) {
    const requestedIds = Array.from(
      new Set([
        ...(dto.replaceImageIds ?? []),
        ...(dto.deleteImageIds ?? []),
      ]),
    );

    if (requestedIds.length > 0) {
      const existingById = new Map(existingImages.map((img) => [img.id, img]));
      const missingIds = requestedIds.filter((id) => !existingById.has(id));
      if (missingIds.length > 0) {
        throw new BadRequestException(
          `Invalid product image id(s): ${missingIds.join(', ')}`,
        );
      }

      return {
        imagesToDelete: requestedIds.map((id) => existingById.get(id)!),
        isTargetedReplacement: true,
      };
    }

    if (hasNewFiles && !dto.keepExistingImages) {
      return {
        imagesToDelete: existingImages,
        isTargetedReplacement: false,
      };
    }

    return {
      imagesToDelete: [],
      isTargetedReplacement: false,
    };
  }

  private buildNewProductImagesData(
    productId: string,
    uploadedResults: { url: string }[],
    existingImages: {
      id: string;
      altText: string | null;
      isMain: boolean;
      sortOrder: number;
    }[],
    imagesToDelete: {
      id: string;
      altText: string | null;
      isMain: boolean;
      sortOrder: number;
    }[],
    isTargetedReplacement: boolean,
    dto: UpdateProductDto,
  ) {
    const deletedIds = new Set(imagesToDelete.map((img) => img.id));
    const remainingImages = existingImages.filter((img) => !deletedIds.has(img.id));

    if (
      isTargetedReplacement &&
      uploadedResults.length === imagesToDelete.length &&
      imagesToDelete.length > 0
    ) {
      const shouldOverrideMain = dto.isMain === true;
      const newImages = uploadedResults.map((result, index) => {
        const replaced = imagesToDelete[index];
        return {
          productId,
          url: result.url,
          altText: dto.altText ?? replaced.altText ?? `Product image ${index + 1}`,
          isMain:
            dto.isMain !== undefined
              ? index === 0 && dto.isMain
              : replaced.isMain,
          sortOrder: replaced.sortOrder,
        };
      });

      return {
        unsetExistingMain: shouldOverrideMain,
        newImages,
      };
    }

    const maxSortOrder = remainingImages.reduce(
      (max, img) => Math.max(max, img.sortOrder),
      -1,
    );
    const nextSortOrder = maxSortOrder + 1;
    const remainingHasMain = remainingImages.some((img) => img.isMain);
    const shouldMarkFirstAsMain =
      dto.isMain !== undefined ? dto.isMain : !remainingHasMain;

    const newImages = uploadedResults.map((result, index) => ({
      productId,
      url: result.url,
      altText: dto.altText ?? `Product image ${index + 1}`,
      isMain: index === 0 && shouldMarkFirstAsMain,
      sortOrder: nextSortOrder + index,
    }));

    return {
      unsetExistingMain: dto.isMain === true && remainingHasMain,
      newImages,
    };
  }

  async updateProduct(
    productId: string,
    dto: UpdateProductDto,
    imageFiles?: Express.Multer.File[],
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        images: { orderBy: { sortOrder: 'asc' } },
      },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const files = imageFiles ?? [];
    if (files.length > 10) {
      throw new BadRequestException('A maximum of 10 product images can be uploaded');
    }

    const totalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (totalSize > 50 * 1024 * 1024) {
      throw new BadRequestException('Total product image size must not exceed 50MB');
    }

    const { imagesToDelete, isTargetedReplacement } = this.resolveImagesToDelete(
      product.images,
      dto,
      files.length > 0,
    );

    const uploadedResults =
      files.length > 0
        ? await this.s3Service.uploadMultipleFiles(files, 'products')
        : [];

    try {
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

        if (dto.variations?.length) {
          for (const v of dto.variations) {
            const variation = await tx.productVariation.findUnique({
              where: { id: v.id },
            });

            if (!variation || variation.productId !== productId) {
              throw new BadRequestException(`Invalid variation ${v.id}`);
            }

            await tx.productVariation.update({
              where: { id: v.id },
              data: {
                ...(v.variationName !== undefined && { variationName: v.variationName }),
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

        /* ============================
           IMAGES UPDATE
           ============================ */

        if (imagesToDelete.length > 0) {
          await tx.productImage.deleteMany({
            where: {
              productId,
              id: { in: imagesToDelete.map((img) => img.id) },
            },
          });
        }

        if (uploadedResults.length > 0) {
          const { unsetExistingMain, newImages } = this.buildNewProductImagesData(
            productId,
            uploadedResults,
            product.images,
            imagesToDelete,
            isTargetedReplacement,
            dto,
          );

          if (unsetExistingMain) {
            await tx.productImage.updateMany({
              where: { productId, isMain: true },
              data: { isMain: false },
            });
          }

          await tx.productImage.createMany({
            data: newImages,
          });
        } else if (imagesToDelete.some((img) => img.isMain)) {
          const firstRemaining = await tx.productImage.findFirst({
            where: { productId },
            orderBy: { sortOrder: 'asc' },
          });
          if (firstRemaining && !firstRemaining.isMain) {
            await tx.productImage.update({
              where: { id: firstRemaining.id },
              data: { isMain: true },
            });
          }
        }
      });
    } catch (error) {
      if (uploadedResults.length > 0) {
        await this.s3Service
          .deleteMultipleFiles(uploadedResults.map((res) => res.key))
          .catch((cleanupErr) =>
            this.logger.warn(
              `Failed to rollback newly uploaded S3 files after DB error: ${cleanupErr.message}`,
            ),
          );
      }
      throw error;
    }

    if (imagesToDelete.length > 0) {
      await this.s3Service
        .deleteMultipleFilesByUrls(imagesToDelete.map((img) => img.url))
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
      data: fullProduct,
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

          // Apply stock status filter
          if (stockStatus && varStockStatus !== stockStatus) {
            continue;
          }

          productItems.push({
            id: product.id,
            productName: `${product.name} - ${variation.variationName}`,
            firstImage,
            images,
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

