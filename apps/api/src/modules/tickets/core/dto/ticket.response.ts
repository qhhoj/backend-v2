import { ApiProperty } from '@nestjs/swagger';
import {
  TICKET_LINK_TYPES,
  TICKET_TIMELINE_TYPES,
  type TicketLinkType,
  type TicketTimelineType,
} from '@libs/database';
import { UserSummaryResponse } from '../../../shared/dto/user-summary.response';

export class TicketLinkResponse {
  /**
   * problem for a ticket about a problem, general for a site issue, contest for
   * a question to a contest's organisers.
   */
  @ApiProperty({ enum: TICKET_LINK_TYPES })
  type!: TicketLinkType;
  /** Id of the problem, issue or contest. */
  id!: string;
  /** The problem code or contest key; null for a general issue and for a deleted problem or contest. */
  key!: string | null;
  /** The problem or contest name, or the issue url. */
  title!: string;
  /**
   * SPA path for a problem or contest, the absolute url for a general issue;
   * empty when the problem or contest is gone.
   */
  url!: string;
}

/** The contest a ticket was filed from. */
export class TicketContestResponse {
  /** Contest key. */
  key!: string;
  /** Contest name. */
  name!: string;
}

export class TicketListItemResponse {
  /** Id of the ticket. */
  id!: string;
  /** Ticket title. */
  title!: string;
  /** The user who filed the ticket. */
  creator!: UserSummaryResponse;
  /** Users assigned to handle the ticket. */
  assignees!: UserSummaryResponse[];
  /** What the ticket is about. */
  link!: TicketLinkResponse;
  /** The contest it was filed from, whose editors read it; null outside a contest. */
  contest!: TicketContestResponse | null;
  /** False once the ticket is closed. */
  isOpen!: boolean;
  /**
   * Marked good by staff: counts toward the creator's contribution points.
   */
  isContributive!: boolean;
  /** Number of messages. */
  messageCount!: number;
  /** When the ticket was filed, ISO 8601. */
  createdAt!: Date;
  /** When the newest message was posted, ISO 8601. */
  lastMessageAt!: Date;
}

export class TicketMessageResponse {
  /** Id of the message. */
  id!: string;
  /** The user who wrote the message. */
  author!: UserSummaryResponse;
  /** Rendered at save in the `user` style (raw HTML escaped). */
  bodyHtml!: string;
  /** When the message was posted, ISO 8601. */
  createdAt!: Date;
}

/** What the viewer may do beyond reading and open/close. */
export class TicketPermissionsResponse {
  /** The caller may edit the notes. */
  editNotes!: boolean;
  /** The caller may mark the ticket good. */
  markGood!: boolean;
  /** The caller may change the assignees. */
  assign!: boolean;
  /** The caller may take the ticket on themselves or hand it back (`POST`/`DELETE /tickets/{id}/claim`). */
  claim!: boolean;
}

/** A state change of the ticket, shown between the messages. */
export class TicketTimelineEventResponse {
  /** Id of the event. */
  id!: string;
  @ApiProperty({ enum: TICKET_TIMELINE_TYPES, enumName: 'TicketTimelineType' })
  type!: TicketTimelineType;
  /** The user who made the change. */
  actor!: UserSummaryResponse;
  /** The assignee of `assigned` / `unassigned`, else null. */
  target!: UserSummaryResponse | null;
  /** When the change was made, ISO 8601. */
  at!: Date;
}

/** One row of the thread: exactly one of `message` and `event` is set, matching `kind`. */
export class TicketTimelineEntryResponse {
  /** message or event; the matching property is set and the other is null. */
  kind!: 'message' | 'event';
  /** When the entry happened, ISO 8601. */
  at!: Date;
  /** The message, when kind is message. */
  message!: TicketMessageResponse | null;
  /** The state change, when kind is event. */
  event!: TicketTimelineEventResponse | null;
}

export class TicketDetailResponse extends TicketListItemResponse {
  /**
   * Staff-only internal notes: set for those who may edit them
   * (`can.editNotes`: staff and assignees), null for every other reader.
   */
  notes!: string | null;
  /** The ticket's messages, oldest first. */
  messages!: TicketMessageResponse[];
  /**
   * Messages and state changes by time (equal instants: message first);
   * `marked-good` and `unmarked-good` only for those who may mark the ticket
   * good (`can.markGood`).
   */
  timeline!: TicketTimelineEntryResponse[];
  /** What the caller may do with the ticket. */
  can!: TicketPermissionsResponse;
}
