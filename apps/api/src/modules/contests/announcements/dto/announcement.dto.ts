import { IntQuery, LowercaseUuid } from '@libs/common';
import { ANNOUNCEMENT_TITLE_MAX } from '@libs/database';
import { MAX_MARKDOWN_LENGTH } from '../../../problems/core/dto/limits';
import { IsString, IsUUID, Length, MaxLength } from 'class-validator';

export class CreateAnnouncementDto {
  /** Announcement title. */
  @IsString() @Length(1, ANNOUNCEMENT_TITLE_MAX) title!: string;
  /** Announcement body in Markdown; it is rendered to HTML when saved. */
  @IsString() @MaxLength(MAX_MARKDOWN_LENGTH) description!: string;
}

export class AnnouncementPreviewDto {
  /** Markdown to render, as the announcement body would be. */
  @IsString() @MaxLength(MAX_MARKDOWN_LENGTH) description!: string;
}

export class AnnouncementPreviewResponse {
  /** The Markdown rendered to HTML. */
  html!: string;
}

export class AnnouncementListQueryDto {
  /** 1-based page number. */
  @IntQuery(1, 10000)
  page: number = 1;
  /** Announcements per page, 1 to 50. */
  @IntQuery(1, 50)
  pageSize: number = 20;
}

/** The key stays unvalidated like `ContestKeyParamDto`; a malformed id is a 400. */
export class AnnouncementIdParamDto {
  /** Key of the contest. */
  @IsString() key!: string;
  /** Id of the announcement. */
  @LowercaseUuid() @IsUUID('7') id!: string;
}
