import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    IsArray,
    IsBoolean,
    IsDateString,
    IsInt,
    IsNumber,
    IsOptional,
    IsString,
    Min,
} from 'class-validator';

const parseVariationImagesInput = ({ value }: { value: unknown }) => {
    if (value === undefined || value === null || value === '') return undefined;
    let parsed = value;
    if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return undefined;
        try {
            parsed = JSON.parse(trimmed);
        } catch {
            throw new BadRequestException('Invalid JSON format for variation images');
        }
    }
    if (!Array.isArray(parsed)) return parsed;
    if (parsed.length === 0) return [];
    const filtered = parsed
        .map((item) => (typeof item === 'string' ? item.trim() : item))
        .filter((item) => item !== undefined && item !== null && item !== '');
    if (filtered.length === 0) return undefined;
    return filtered;
};

export class UpdateProductVariationDto {
    /** Required to identify variation */
    @ApiProperty({ description: 'Existing product variation ID' })
    @IsString()
    id: string;

    /** Optional but validated if present */
    @ApiPropertyOptional({ description: 'Parent product ID' })
    @IsOptional()
    @IsString()
    productId?: string; // will be validated but NOT updated

    @ApiPropertyOptional({ description: 'Variation name', example: 'Large - Red' })
    @IsOptional()
    @IsString()
    variationName?: string;

    @ApiPropertyOptional({
        description:
            'Variation image URL list (JSON string[] stored on ProductVariation.images). Merged after any uploaded files for this variation.',
        type: [String],
        example: ['https://example.com/variation-1.png'],
    })
    @IsOptional()
    @Transform(parseVariationImagesInput)
    @IsArray()
    @IsString({ each: true })
    images?: string[];

    @ApiPropertyOptional({
        description:
            'Number of uploaded files from the multipart `variationImages` field assigned to this variation in order',
        example: 1,
    })
    @IsOptional()
    @Transform(({ value }) =>
        value === undefined || value === null || value === '' ? undefined : Number(value),
    )
    @IsInt()
    @Min(0)
    imageCount?: number;

    @ApiPropertyOptional({ description: 'Unique SKU', example: 'TSHIRT-L-RED' })
    @IsOptional()
    @IsString()
    sku?: string;

    @ApiPropertyOptional({ description: 'Discounted price', example: 499 })
    @IsOptional()
    @IsNumber()
    @Transform(({ value }) => Number(value))
    discountedPrice?: number;

    @ApiPropertyOptional({ description: 'Actual price', example: 699 })
    @IsOptional()
    @IsNumber()
    @Transform(({ value }) => Number(value))
    actualPrice?: number;

    @ApiPropertyOptional({ description: 'Stock count', example: 20 })
    @IsOptional()
    @IsNumber()
    @Transform(({ value }) => Number(value))
    stockCount?: number;

    @ApiPropertyOptional({ description: 'Availability flag', example: true })
    @IsOptional()
    @IsBoolean()
    @Transform(({ value }) => value === true || value === 'true')
    isAvailable?: boolean;

    @ApiPropertyOptional({ description: 'Variation type', example: 'size' })
    @IsOptional()
    @IsString()
    variationType?: string;

    @ApiPropertyOptional({
        description: 'Variation attributes object',
        example: { size: 'L', color: 'Red' },
    })
    @IsOptional()
    attributes?: Record<string, any>;

    /** ✅ Explicitly allowed but NEVER used */
    @ApiPropertyOptional({ description: 'Ignored timestamp field' })
    @IsOptional()
    @IsDateString()
    createdAt?: string;

    @ApiPropertyOptional({ description: 'Ignored timestamp field' })
    @IsOptional()
    @IsDateString()
    updatedAt?: string;

}
