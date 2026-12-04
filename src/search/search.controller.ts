import { Controller, Get, Query } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { SearchService } from './search.service';
import { AutocompleteQueryDto } from './dto/autocomplete-query.dto';

@ApiTags('Search')
@Controller('search')
export class SearchController {
  constructor(private readonly searchService: SearchService) {}

  @Get('autocomplete')
  @ApiOperation({
    summary: 'Autocomplete search across products, categories and sub-categories',
    description:
      'Products match on name, description, variation title, variation name/SKU, sub-category and category name. ' +
      'Categories and sub-categories match on name, slug and description. Only active records are returned. ' +
      'Results are ranked: exact > prefix > word-prefix > contains.',
  })
  @ApiQuery({ name: 'q', required: true, description: 'Search keyword' })
  @ApiQuery({ name: 'limit', required: false, description: 'Max results per group (1-20, default 5)' })
  @ApiQuery({
    name: 'types',
    required: false,
    description: 'Comma separated: product,category,subcategory (default all)',
  })
  @ApiOkResponse({ description: 'Autocomplete results grouped by type' })
  autocomplete(@Query() query: AutocompleteQueryDto) {
    return this.searchService.autocomplete(query);
  }
}
