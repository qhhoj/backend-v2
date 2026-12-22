import { IsBoolean, IsOptional } from 'class-validator';

/** What to publish with the problems of a contest. */
export class PublishProblemsDto {
  /** Also release the editorials; default false. */
  @IsOptional() @IsBoolean() editorials?: boolean;
  /** Report what would happen and write nothing; default false. */
  @IsOptional() @IsBoolean() dryRun?: boolean;
}
