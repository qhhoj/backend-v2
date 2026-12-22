import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { Contest, ContestTag } from '@libs/database';
import type { Migration } from '../migration';

/** Gives each tag that a contest carries a catalogue row, named by its slug, when it has none: the
 * public tag list shows catalogue rows only. */
@Injectable()
export class ContestTagCatalogueMigration implements Migration {
  readonly id = '2026-12-22-contest-tag-catalogue';

  constructor(
    @InjectModel(Contest.name) private readonly contests: Model<Contest>,
    @InjectModel(ContestTag.name) private readonly tags: Model<ContestTag>,
  ) {}

  /** Inserts only: a row an editor has or creates meanwhile is never changed. */
  async run(): Promise<number> {
    const slugs = await this.contests.distinct('tags').exec();
    if (!slugs.length) return 0;
    const now = new Date();
    const { upsertedCount } = await this.tags.bulkWrite(
      slugs.map((slug) => ({
        updateOne: {
          filter: { slug },
          update: {
            $setOnInsert: {
              name: slug,
              color: 'tag-1',
              createdAt: now,
              updatedAt: now,
            },
          },
          upsert: true,
          // Otherwise Mongoose sets a new `updatedAt` on the rows that exist.
          timestamps: false,
        },
      })),
    );
    return upsertedCount;
  }
}
