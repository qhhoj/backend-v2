import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import type { AnnouncedProblem } from '@libs/community';
import { Problem, User } from '@libs/database';
import type { Model } from 'mongoose';

const ANNOUNCED_FIELDS = {
  code: 1,
  name: 1,
  description: 1,
  timeLimit: 1,
  memoryLimit: 1,
  points: 1,
};

@Injectable()
export class AnnouncementRepository {
  constructor(
    @InjectModel(Problem.name) private readonly problems: Model<Problem>,
    @InjectModel(User.name) private readonly users: Model<User>,
  ) {}

  /** What the new-problem announcement shows, and the creator's username; null when either is gone. */
  async find(
    problemId: string,
    requesterId: string,
  ): Promise<{ problem: AnnouncedProblem; username: string } | null> {
    const [problem, requester] = await Promise.all([
      this.problems
        .findById(problemId, ANNOUNCED_FIELDS)
        .lean<AnnouncedProblem>()
        .exec(),
      this.users.findById(requesterId, { username: 1 }).lean().exec(),
    ]);
    return problem && requester
      ? { problem, username: requester.username }
      : null;
  }
}
