import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

/**
 * The decorators apply bottom first, so validation issues keep their order. The
 * bounds are listed here, because the swagger plugin reads only decorators on
 * the property.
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
