import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { Model } from 'mongoose';
import { retryOnDuplicateKey } from '@libs/common';
import { ContestPublicRankingLink } from '@libs/database';
import { generateRankingToken, linkExpiry } from './ranking-link';

const TOKEN_ATTEMPTS = 10;

@Injectable()
export class RankingLinksRepository {
  constructor(
    @InjectModel(ContestPublicRankingLink.name)
    private readonly links: Model<ContestPublicRankingLink>,
  ) {}

  findByContest(contestId: string) {
    return this.links.findOne({ contest: contestId }).exec();
  }

  findByToken(token: string) {
    return this.links
      .findOne({ token })
      .lean<ContestPublicRankingLink>()
      .exec();
  }

  /**
   * A concurrent create for the same contest returns the winner's link, and a
   * token collision retries.
   */
  async getOrCreate(contestId: string, now: Date) {
    return retryOnDuplicateKey(async () => {
      const existing = await this.findByContest(contestId);
      if (existing) return existing;
      return this.links.create({
        contest: contestId,
        token: generateRankingToken(),
        regeneratedAt: now,
      });
    }, TOKEN_ATTEMPTS);
  }

  update(id: string, changes: Partial<ContestPublicRankingLink>) {
    return this.links
      .findByIdAndUpdate(
        id,
        { $set: changes },
        { new: true, runValidators: true },
      )
      .exec();
  }

  /** A new token restarts minute and day expiries. */
  async regenerate(link: ContestPublicRankingLink, now: Date) {
    return retryOnDuplicateKey(
      () =>
        this.update(link._id, {
          token: generateRankingToken(),
          regeneratedAt: now,
          expiresAt: linkExpiry(link, now),
        }),
      TOKEN_ATTEMPTS,
      'token',
    );
  }
}
