import {
    IsString,
    IsOptional,
    IsBoolean,
    IsNumber,
    ValidateNested,
    IsArray,
    IsInt,
    Allow,
} from 'class-validator';
import { Transform, Type, plainToInstance } from 'class-transformer';
import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { UpdateProductVariationDto } from './update-product-variation.dto';
import { CreateProductImageDto } from './create-product.dto';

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

export class UpdateProductDto {
    @ApiPropertyOptional({ description: 'Product name', example: 'Classic Cotton Shirt' })
    @IsOptional()
    @IsString()
    name?: string;

    @ApiPropertyOptional({ description: 'SubCategory ID (UUID)' })
    @IsOptional()
    @Transform(({ value }) => (value === '' ? undefined : value))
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

    @ApiPropertyOptional({
        description:
            'Product image files (multipart/form-data) or image objects ({ url, altText, isMain, sortOrder }). Replaces all existing product images.',
        type: 'array',
        items: { type: 'string', format: 'binary' },
    })
    @IsOptional()
    @Transform(({ value }) => {
        if (value === undefined || value === null || value === '') return undefined;
        let parsed = value;
        if (typeof value === 'string') {
            const trimmed = value.trim();
            if (!trimmed) return undefined;
            try {
                parsed = JSON.parse(trimmed);
            } catch {
                throw new BadRequestException('Invalid JSON format for images');
            }
        }
        if (!Array.isArray(parsed)) return parsed;
        const filtered = parsed.filter(
            (item) => item !== undefined && item !== null && item !== '',
        );
        if (filtered.length === 0) return undefined;
        return plainToInstance(CreateProductImageDto, filtered);
    })
    @IsArray()
    @ValidateNested({ each: true })
    @Type(() => CreateProductImageDto)
    images?: CreateProductImageDto[];

    @ApiPropertyOptional({
        description:
            'Variation image file(s) uploaded via multipart/form-data. Applies to a single entry in `variations`, or distribute across multiple variations using `imageCount`, or use `variationImages[<variationId>]` / `variationImages[<index>]`.',
        type: 'array',
        items: { type: 'string', format: 'binary' },
    })
    @Allow()
    @IsOptional()
    @Transform(({ value }) => (value === '' ? undefined : value))
    variationImages?: any;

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
