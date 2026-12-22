import { ApiTags } from '@nestjs/swagger';
import { Body, Controller, Param, Patch } from '@nestjs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { RefuseNullFieldsPipe } from '@libs/common';
import { TicketIdParamDto } from '../core/dto/ticket-params.dto';
import { TicketDetailResponse } from '../core/dto/ticket.response';
import { UpdateTicketDto } from './dto/update-ticket.dto';
import { TicketUpdatesService } from './ticket-updates.service';

@ApiTags('Tickets')
@Controller('api/internal/tickets/:id')
export class TicketUpdatesController {
  constructor(private readonly updates: TicketUpdatesService) {}

  /**
   * Update a ticket
   *
   * @remarks
   * Changes only the fields sent: `isOpen`, `notes` (assignees and staff), and
   * for staff `isContributive`, `assignees`, `title` and `problem`. Staff
   * cannot mark their own ticket. Errors: 400 `assignee_unknown` or
   * `problem_unknown`, and 409 `conflict` if the ticket changed meanwhile. A
   * refused request changes nothing.
   */
  @Patch()
  update(
    @CurrentAuth() auth: AuthContext,
    @Param() { id }: TicketIdParamDto,
    @Body(new RefuseNullFieldsPipe()) body: UpdateTicketDto,
  ): Promise<TicketDetailResponse> {
    return this.updates.update(auth.principal, id, body);
  }
}
