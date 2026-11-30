import { IntQuery } from '@libs/common';

export class PolygonSyncRunsQueryDto {
  /** Page number, starting at 1. */
  @IntQuery(1, 10000)
  page: number = 1;

  /** Runs per page, 1-100. */
  @IntQuery(1, 100)
  pageSize: number = 20;
}
