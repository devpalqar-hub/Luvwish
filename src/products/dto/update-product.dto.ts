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
    @IsOptional()
    @IsString()
    name?: string;

    @IsOptional()
    @IsString()
    subCategoryId?: string;

    @IsOptional()
    @Transform(toOptionalNumber)
    @IsNumber()
    discountedPrice?: number;

    @IsOptional()
    @Transform(toOptionalNumber)
    @IsNumber()
    actualPrice?: number;

    @IsOptional()
    @Transform(toOptionalNumber)
    @IsInt()
    stockCount?: number;

    @IsOptional()
    @IsString()
    description?: string;

    @IsOptional()
    @IsString()
    variationTitle?: string;

    @IsOptional()
    @IsString()
    sizeChart?: string;

    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isActive?: boolean;

    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isFeatured?: boolean;

    /* Image update options (for multipart/form-data or JSON) */
    @IsOptional()
    @Transform(toOptionalStringArray)
    @IsArray()
    @IsString({ each: true })
    replaceImageIds?: string[];

    @IsOptional()
    @Transform(toOptionalStringArray)
    @IsArray()
    @IsString({ each: true })
    deleteImageIds?: string[];

    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    keepExistingImages?: boolean;

    @IsOptional()
    @IsString()
    altText?: string;

    @IsOptional()
    @Transform(toOptionalBoolean)
    @IsBoolean()
    isMain?: boolean;

    /* variations (JSON array or JSON string in multipart/form-data) */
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
