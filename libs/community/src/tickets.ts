import { excerpt } from '@libs/common';
import { discordText } from './discord';

export const TICKET_TITLE_MAX_LENGTH = 100;
export const TICKET_BODY_MAX_LENGTH = 8192;
export const TICKET_NOTES_MAX_LENGTH = 8192;
export const TICKET_ISSUE_URL_MAX_LENGTH = 200;
/** Embedded messages per ticket; enforced inside the `$push` filter. */
export const TICKET_MESSAGE_CAP = 500;
export const TICKETS_PAGE_SIZE = 50;
export const TICKET_ASSIGNEES_MAX = 20;

/**
 * A `Message: ` prefix, then the message as plain text, cut to 100 code points
 * in total.
 */
export const ticketMessageDescription = (body: string): string =>
  `Message: ${discordText(excerpt(body, 100 - 'Message: '.length))}`;

/**
 * The title is shown as plain text, so it cannot close the link text or change
 * the target.
 */
export const newTicketDescription = ({
  title,
  ticketUrl,
  body,
}: {
  title: string;
  ticketUrl: string;
  body: string;
}): string =>
  `Title: [${discordText(title)}](${ticketUrl})\n${ticketMessageDescription(body)}`;
