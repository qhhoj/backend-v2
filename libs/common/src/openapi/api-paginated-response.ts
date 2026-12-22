import { applyDecorators } from '@nestjs/common';
import type { Type } from '@nestjs/common';
import {
  ApiExtension,
  ApiExtraModels,
  ApiOkResponse,
  getSchemaPath,
} from '@nestjs/swagger';
import { CursorPageMetaResponse } from './cursor-page-meta.response';
import { HasMorePageMetaResponse } from './has-more-page-meta.response';
import { PageMetaResponse } from './page-meta.response';

/** Documents a `Paginated<Item>` return: `{ data: Item[], meta }`, the interceptor's envelope. */
const listWith =
  (meta: Type) =>
  <Item extends Type>(item: Item) =>
    applyDecorators(
      ApiExtraModels(item, meta),
      ApiExtension('x-enveloped', true),
      ApiOkResponse({
        schema: {
          type: 'object',
          required: ['data', 'meta'],
          properties: {
            data: { type: 'array', items: { $ref: getSchemaPath(item) } },
            meta: { $ref: getSchemaPath(meta) },
          },
        },
      }),
    );

export const ApiPaginatedResponse = listWith(PageMetaResponse);
/** No total: `{ page, pageSize, hasMore }`. */
export const ApiHasMoreResponse = listWith(HasMorePageMetaResponse);
/** By cursor: `{ pageSize, nextBefore }`. */
export const ApiCursorResponse = listWith(CursorPageMetaResponse);
