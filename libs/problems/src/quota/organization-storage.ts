import type { Model } from 'mongoose';
import { toUuid, uuidStr } from '@libs/database';
import type { Problem } from '@libs/database';

/**
 * Charged to the first listed organization. Deleted but not yet purged problems
 * count, because their data is still on disk.
 */
export async function sumStoredBytesByOrganization(
  problems: Model<Problem>,
  organizationIds: readonly string[],
): Promise<Map<string, number>> {
  const ids = organizationIds.map(toUuid);
  const rows = await problems.aggregate<{ _id: unknown; bytes: number }>([
    {
      $match: {
        isOrganizationPrivate: true,
        purgedAt: null,
        organizations: { $in: ids },
      },
    },
    {
      $group: {
        _id: { $arrayElemAt: ['$organizations', 0] },
        bytes: {
          $sum: {
            $add: [
              '$dataBytes',
              { $ifNull: ['$pdfStatementBytes', 0] },
              { $ifNull: ['$materialBytes', 0] },
            ],
          },
        },
      },
    },
    { $match: { _id: { $in: ids } } },
  ]);
  return new Map(rows.map((row) => [uuidStr(row._id), row.bytes]));
}
