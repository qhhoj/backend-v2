import { Transform } from 'class-transformer';
import {
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { IntQuery, toArray } from '@libs/common';
import { TAG_JUDGES } from '../tag-links';

export class TagProblemListQueryDto {
  /** Page number, from 1. */
  @IntQuery(1, 10000)
  page: number = 1;
  /** Items per page, 1 to 100. */
  @IntQuery(1, 100)
  pageSize: number = 50;
  /** Case-insensitive substring of the code or name (legacy `icontains`). */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Matches(/^[^\0]*$/)
  search?: string;
  /** A tag code. */
  @IsOptional() @IsString() @MaxLength(30) tag?: string;
  /** Only problems from these judges: `Atcoder`, `Codeforces`, `CodeforcesGym`, `Kattis` or `VNOJ`; repeat the parameter. */
  @IsOptional()
  @Transform(toArray)
  @IsIn(TAG_JUDGES, { each: true })
  judges?: string[];
}
