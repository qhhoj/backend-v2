import { ApiTags } from '@nestjs/swagger';
import { Controller, Get, Param, Query } from '@nestjs/common';
import { CurrentAuth, optionalPrincipal, Public } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { CommentsService } from './comments.service';
import {
  CommentIdParamDto,
  CommentPageParamsDto,
  CommentPageQueryDto,
} from './dto/comment-params.dto';
import type {
  CommentDetailResponse,
  CommentLocationResponse,
  CommentPageResponse,
} from './dto/comment.response';

@Public()
@ApiTags('Comments')
@Controller('api/internal/comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  /**
   * List the comments of a page
   *
   * @remarks
   * Public. Returns 20 top-level comments per page with all their replies, for
   * a `type` and its `key` (problem code, contest key or post id). `postBlock`
   * says why you cannot comment: `signed_out`, `contest`, `locked`, `muted` or
   * `needs_solved`. Only `judge.change_comment` holders see hidden comments.
   * 404 `not_found` for an unknown or unreadable page, and 403 `forbidden`
   * while an official contest closes comments. Contestants see no contest
   * problem threads.
   */
  @Get('pages/:type/:key')
  page(
    @CurrentAuth() auth: AuthContext | undefined,
    @Param() { type, key }: CommentPageParamsDto,
    @Query() { page }: CommentPageQueryDto,
  ): Promise<CommentPageResponse> {
    return this.comments.page(optionalPrincipal(auth), type, key, page);
  }

  /**
   * Locate a comment
   *
   * @remarks
   * Public. Returns the page a comment belongs to and the listing page number
   * (`?page=` of the page listing) holding its thread for this viewer, so a
   * `#comment-<id>` link can open the right page. Fails with 404 `not_found`
   * like getting the comment.
   */
  @Get(':id/location')
  locate(
    @CurrentAuth() auth: AuthContext | undefined,
    @Param() { id }: CommentIdParamDto,
  ): Promise<CommentLocationResponse> {
    return this.comments.locate(optionalPrincipal(auth), id);
  }

  /**
   * Get a comment
   *
   * @remarks
   * Public. Returns one comment with the link to its page. Hidden comments are
   * only returned to holders of `judge.change_comment`. Fails with 404
   * `not_found` for malformed, unknown, hidden or unreadable comments.
   */
  @Get(':id')
  detail(
    @CurrentAuth() auth: AuthContext | undefined,
    @Param() { id }: CommentIdParamDto,
  ): Promise<CommentDetailResponse> {
    return this.comments.detail(optionalPrincipal(auth), id);
  }
}
