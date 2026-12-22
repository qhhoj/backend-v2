import { isSafeNotificationPath } from './notifications';
import {
  assignedTicketDraft,
  newTicketDraft,
  ticketGroupKey,
  ticketMessageDraft,
  ticketRecipients,
  ticketStatusDraft,
} from './ticket-notifications';

describe('ticketRecipients', () => {
  it('lists every id once and never the actor', () => {
    expect(ticketRecipients('actor', ['a', 'actor'], ['b', 'a'], [])).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('ticket drafts', () => {
  const drafts = [
    newTicketDraft({ ticketId: 't1', title: 'Lỗi', body: 'Chi tiết' }),
    assignedTicketDraft({ ticketId: 't1', title: 'Lỗi' }),
    ticketMessageDraft({
      ticketId: 't1',
      ticketTitle: 'Lỗi',
      body: 'Đã sửa',
      priority: 'high',
    }),
    ticketStatusDraft({ ticketId: 't1', ticketTitle: 'Lỗi', open: false }),
  ];

  it('merge into one group per ticket and point at the ticket page', () => {
    for (const draft of drafts) {
      expect(draft.groupKey).toBe(ticketGroupKey('t1'));
      expect(draft.path).toBe('/tickets/t1');
      expect(isSafeNotificationPath(draft.path)).toBe(true);
    }
  });

  it('show a message as plain text, cut after its markup is gone', () => {
    const body = `**WA** ở [test 3](https://example.com/${'x'.repeat(200)}) ạ`;
    expect(newTicketDraft({ ticketId: 't1', title: 'Lỗi', body }).body).toBe(
      'WA ở test 3 ạ',
    );
    const message = { ticketId: 't1', ticketTitle: 'Lỗi a_b_c' };
    const reply = (text: string) =>
      ticketMessageDraft({ ...message, body: text, priority: 'normal' }).body;
    expect(reply(body)).toBe('Lỗi a_b_c: WA ở test 3 ạ');
    expect(reply('![](/m/a.png)')).toBe('Lỗi a_b_c');
  });

  it('tells closing from reopening', () => {
    expect(drafts[3].title).toContain('đóng');
    expect(
      ticketStatusDraft({ ticketId: 't1', ticketTitle: 'Lỗi', open: true })
        .title,
    ).toContain('mở lại');
  });
});
