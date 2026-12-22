import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { IntQuery } from '@libs/common';

export const MODERATION_STATES = [
  'hidden',
  'scheduled',
  'organization',
  'any',
] as const;
export type ModerationState = (typeof MODERATION_STATES)[number];

/**
 * The moderation board's lists: `hidden` (drafts), `scheduled` (visible,
 * publishing later), `organization` (every organization post) or `any` (every
 * post).
 */
export class PostModerationQueryDto {
  @IsIn(MODERATION_STATES) state!: ModerationState;

  /** Text in the title (ignoring case and Vietnamese accents), or the exact username of an author. */
  @IsOptional() @IsString() @MaxLength(100) search?: string;

  /** Slug of one organization: keeps only its posts. An unknown slug matches nothing. */
  @IsOptional() @IsString() @MaxLength(128) organization?: string;

  /** 1-based page number. */
  @IntQuery(1, 10000)
  page: number = 1;
}
