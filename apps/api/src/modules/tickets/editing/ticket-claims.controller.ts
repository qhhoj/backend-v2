import { ApiTags } from '@nestjs/swagger';
import { Controller, Delete, HttpCode, Param, Post } from '@nestjs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { TicketIdParamDto } from '../core/dto/ticket-params.dto';
import { TicketDetailResponse } from '../core/dto/ticket.response';
import { TicketClaimsService } from './ticket-claims.service';

@ApiTags('Tickets')
@Controller('api/internal/tickets/:id/claim')
export class TicketClaimsController {
  constructor(private readonly claims: TicketClaimsService) {}

  /**
   * Take a ticket
   *
   * @remarks
   * For staff with `judge.change_ticket`, an editor of the linked problem or an
   * editor of the contest it was filed from. Makes you its handler; a ticket
   * you already handle is returned unchanged. 409 `ticket_claimed` if someone
   * else handles it, and 409 `ticket_closed` if it is closed. Staff reassign
   * with `PATCH /tickets/{id}`.
   */
  @Post()
  @HttpCode(200)
  claim(
    @CurrentAuth() auth: AuthContext,
    @Param() { id }: TicketIdParamDto,
  ): Promise<TicketDetailResponse> {
    return this.claims.claim(auth.principal, id);
  }

  /**
   * Hand a ticket back
   *
   * @remarks
   * Removes the caller from the ticket's handlers; the others stay. Same
   * rights as taking it.
   */
  @Delete()
  release(
    @CurrentAuth() auth: AuthContext,
    @Param() { id }: TicketIdParamDto,
  ): Promise<TicketDetailResponse> {
    return this.claims.release(auth.principal, id);
  }
}
