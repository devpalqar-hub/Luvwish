import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsDateString, IsNumber, IsOptional, IsString } from 'class-validator';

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
