import { Transform } from 'class-transformer';
import { IsUrl, Length, MaxLength } from 'class-validator';

import { trim } from '../../shared/dto/transforms';

export class CreateTagProblemDto {
  /** URL of the problem on a supported judge; the problem code and judge are derived from it. */
  @IsUrl({ require_protocol: true }) @MaxLength(200) link!: string;
  /** Title of the problem. */
  @Transform(trim) @Length(1, 100) name!: string;
}
