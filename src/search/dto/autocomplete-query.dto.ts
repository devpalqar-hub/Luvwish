import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export const AUTOCOMPLETE_TYPES = ['product', 'category', 'subcategory'] as const;
export type AutocompleteType = (typeof AUTOCOMPLETE_TYPES)[number];

export class AutocompleteQueryDto {
  @ApiProperty({ description: 'Search keyword', example: 'shirt' })
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  q: string;

  @ApiPropertyOptional({ description: 'Max results per group (1-20)', default: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  limit?: number = 5;

  @ApiPropertyOptional({
    description: 'Comma separated groups to search: product,category,subcategory (default: all)',
    example: 'product,category',
  })
  @IsOptional()
  @Transform(({ value }) =>
    (Array.isArray(value) ? value : String(value).split(','))
      .map((v: string) => v.trim().toLowerCase())
      .filter(Boolean),
  )
  @IsIn(AUTOCOMPLETE_TYPES as unknown as string[], { each: true })
  types?: AutocompleteType[];
}
