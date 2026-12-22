import { Injectable } from '@nestjs/common';
import type { Principal } from '@libs/auth';
import { ContestAccess } from '../../contests/core/contest-access';
import { ProblemAccess } from '../../problems/core/problem-access';
import { TicketAccess } from '../core/ticket-access';
import { TicketsRepository } from '../core/tickets.repository';
import { TicketContextService, allOf } from '../core/ticket-context.service';
import type { TicketSummaryResponse } from './dto/ticket-summary.response';

@Injectable()
export class TicketSummaryService {
  constructor(
    private readonly tickets: TicketsRepository,
    private readonly context: TicketContextService,
  ) {}

  async summary(principal: Principal): Promise<TicketSummaryResponse> {
    const [assignedOpen, awaitingStaff, aboutMineOpen] = await Promise.all([
      this.tickets.countAssignedOpen(principal.userId),
      TicketAccess.isStaff(principal)
        ? this.tickets.countAwaitingStaff()
        : Promise.resolve(0),
      this.countAboutMine(principal),
    ]);
    return { assignedOpen, awaitingStaff, aboutMineOpen };
  }

  /**
   * Counts under the list's visibility, so the badge never includes a hidden
   * ticket. Users who cannot edit anything skip the lookups.
   */
  private async countAboutMine(principal: Principal): Promise<number> {
    const mayMake =
      TicketAccess.isStaff(principal) ||
      ProblemAccess.editableFilter(principal) !== null ||
      ContestAccess.editableFilter(principal) !== null;
    if (!mayMake) return 0;
    const [aboutMine, visible] = await Promise.all([
      this.context.aboutMineFilter(principal.userId),
      this.context.visibleTo(principal),
    ]);
    return this.tickets.countOpen(allOf([aboutMine, visible]));
  }
}
