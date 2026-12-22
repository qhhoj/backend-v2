import { assertMailMessage, MailMessage, Mailer } from './mailer';

export class InMemoryMailer implements Mailer {
  readonly sent: MailMessage[] = [];

  send(message: MailMessage): Promise<void> {
    return new Promise((resolve) => {
      assertMailMessage(message);
      this.sent.push(message);
      resolve();
    });
  }
}
