import { ABOUT_MAX_LENGTH } from '@libs/community';
import { IntQuery } from '@libs/common';
import { IsString, MaxLength } from 'class-validator';

export class OrganizationAboutPreviewDto {
  /** Markdown about text to render. */
  @IsString() @MaxLength(ABOUT_MAX_LENGTH) markdown!: string;
}

export class OrganizationHistoryQueryDto {
  /** 1-based page number; 20 revisions per page. */
  @IntQuery(1, 10000)
  page: number = 1;
}
