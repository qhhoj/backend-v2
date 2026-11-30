import { IntQuery } from '@libs/common';

export class DeletedListQueryDto {
  /** Page number, from 1. */
  @IntQuery(1, 10000)
  page: number = 1;
  /** Items per page, 1 to 100. */
  @IntQuery(1, 100)
  pageSize: number = 50;
}
