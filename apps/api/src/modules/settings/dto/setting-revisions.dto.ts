import { IntQuery } from '@libs/common';

export class SettingRevisionsQueryDto {
  /** Page number, starting at 1. */
  @IntQuery(1, 10000)
  page: number = 1;

  /** Revisions per page, 1-100. */
  @IntQuery(1, 100)
  pageSize: number = 20;
}
