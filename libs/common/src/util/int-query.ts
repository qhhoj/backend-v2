import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * An optional integer query parameter from `min` to `max`. The decorators
 * register in the order they would stacked on the property (bottom first), so
 * validation issues keep their order. The bounds are spelled out for the
 * document, since the swagger plugin only reads decorators written on the
 * property.
 */
export const IntQuery = (min: number, max: number) =>
  applyDecorators(
    Max(max),
    Min(min),
    IsInt(),
    Type(() => Number),
    IsOptional(),
    ApiPropertyOptional({ minimum: min, maximum: max }),
  );
