/** The event names are also the keys of the `discord.webhooks` setting. */
export const DISCORD_EVENTS = [
  'on_new_comment',
  'on_new_blogpost',
  'on_new_problem',
  'on_new_suggested_problem',
  'on_new_ticket',
  'on_new_ticket_message',
] as const;
export type DiscordEvent = (typeof DISCORD_EVENTS)[number];

/** The event's URL, else `default`. With neither, nothing is sent. */
export const discordWebhookUrl = (
  urls: Readonly<Record<string, string>>,
  event: DiscordEvent,
): string | null => urls[event] ?? urls.default ?? null;

/**
 * User text shown literally in a Discord embed: the Markdown characters of
 * links, emphasis, code, spoilers and quotes, and the backslash itself, are
 * backslash-escaped.
 */
export const discordText = (text: string): string =>
  text.replace(/[\\[\]()*_~`|>]/g, '\\$&');

export interface DiscordMessage {
  title: string;
  description: string;
  author: { name: string; url: string } | null;
}

export const DISCORD_EMBED_COLOR = 0x03b2f8;

/** No avatar is sent, because it would need the hash of the author's email. */
export const discordPayload = (message: DiscordMessage) => ({
  embeds: [
    {
      title: message.title,
      description: message.description,
      color: DISCORD_EMBED_COLOR,
      ...(message.author ? { author: message.author } : {}),
    },
  ],
  allowed_mentions: { parse: [] as string[] },
});
