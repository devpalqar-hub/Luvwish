import {
    IsString,
    IsOptional,
    IsBoolean,
    IsNumber,
    ValidateNested,
    IsArray,
    IsInt,
} from 'class-validator';
import { Transform, Type, plainToInstance } from 'class-transformer';
import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { UpdateProductVariationDto } from './update-product-variation.dto';

const toOptionalNumber = ({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    return Number(value);
};

const toOptionalBoolean = ({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (value === true || value === 'true' || value === 1 || value === '1') return true;
    if (value === false || value === 'false' || value === 0 || value === '0') return false;
    return value;
};

const toOptionalStringArray = ({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    if (Array.isArray(value)) {
        return value.map((item) => String(item).trim()).filter(Boolean);
    }
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return undefined;
        if (trimmed.startsWith('[')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (Array.isArray(parsed)) {
                    return parsed.map((item) => String(item).trim()).filter(Boolean);
                }
            } catch {
                throw new BadRequestException('Invalid JSON array format for image IDs');
            }
        }
        return trimmed
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean);
    }
    return value;
};

export class UpdateProductDto {
    @ApiPropertyOptional({ description: 'Product name', example: 'Classic Cotton Shirt' })
    @IsOptional()
    @IsString()
    name?: string;

    @ApiPropertyOptional({ description: 'SubCategory ID (UUID)' })
    @IsOptional()
    @IsString()
    subCategoryId?: string;

    @ApiPropertyOptional({ description: 'Discounted price', example: 499 })
    @IsOptional()
    @Transform(toOptionalNumber)
    @IsNumber()
    discountedPrice?: number;

    @ApiPropertyOptional({ description: 'Actual price', example: 799 })
    @IsOptional()
    @Transform(toOptionalNumber)
    @IsNumber()
    actualPrice?: number;

    @ApiPropertyOptional({ description: 'Stock count', example: 50 })
    @IsOptional()
    @Transform(toOptionalNumber)
    @IsInt()
    stockCount?: number;

    @ApiPropertyOptional({ description: 'Product description' })
    @IsOptional()
    @IsString()
    description?: string;

    @ApiPropertyOptional({ description: 'Variation group title', example: 'Size' })
    @IsOptional()
    @IsString()
    variationTitle?: string;

    @ApiPropertyOptional({ description: 'Size chart text or HTML/URL' })
    @IsOptional()
    @IsString()
    sizeChart?: string;

    @ApiPropertyOptional({ description: 'Whether the product is active', example: true })
    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isActive?: boolean;

    @ApiPropertyOptional({ description: 'Whether the product is featured', example: false })
    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isFeatured?: boolean;

    /* Image update options (for multipart/form-data or JSON) */
    @ApiPropertyOptional({
        description:
            'IDs of existing product images to replace with newly uploaded images (accepts array, JSON array string, or comma-separated string). Replaced images hosted in Amazon S3 are deleted from storage.',
        type: [String],
        example: ['image-uuid-1'],
    })
    @IsOptional()
    @Transform(toOptionalStringArray)
    @IsArray()
    @IsString({ each: true })
    replaceImageIds?: string[];

    @ApiPropertyOptional({
        description:
            'IDs of existing product images to delete (accepts array, JSON array string, or comma-separated string). Deleted images hosted in Amazon S3 are removed from storage.',
        type: [String],
        example: ['image-uuid-2'],
    })
    @IsOptional()
    @Transform(toOptionalStringArray)
    @IsArray()
    @IsString({ each: true })
    deleteImageIds?: string[];

    @ApiPropertyOptional({
        description:
            'When uploading new images without replaceImageIds/deleteImageIds, set true to keep existing images instead of replacing all of them (default: false).',
        example: false,
    })
    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    keepExistingImages?: boolean;

    @ApiPropertyOptional({
        description: 'Alt text applied to newly uploaded product images',
        example: 'Front view of Classic Cotton Shirt',
    })
    @IsOptional()
    @IsString()
    altText?: string;

    @ApiPropertyOptional({
        description:
            'Whether the first newly uploaded image should be set as the main product image',
        example: true,
    })
    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isMain?: boolean;

    /* variations (JSON array or JSON string in multipart/form-data) */
    @ApiPropertyOptional({
        description:
            'Product variations to update (JSON array, or JSON stringified array when using multipart/form-data)',
        type: [UpdateProductVariationDto],
    })
    @IsOptional()
    @Transform(({ value }) => {
        if (value === undefined || value === null || value === '') return undefined;
        let parsed = value;
        if (typeof value === 'string') {
            try {
                parsed = JSON.parse(value);
            } catch {
                throw new BadRequestException('Invalid JSON format for variations');
            }
        }
        if (!Array.isArray(parsed)) return parsed;
        return plainToInstance(UpdateProductVariationDto, parsed);
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => UpdateProductVariationDto)
    variations?: UpdateProductVariationDto[];
}
