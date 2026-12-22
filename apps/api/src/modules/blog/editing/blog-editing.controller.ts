import { ApiTags } from '@nestjs/swagger';
import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { CurrentAuth } from '@libs/auth';
import type { AuthContext } from '@libs/auth';
import { RefuseNullFieldsPipe } from '@libs/common';
import { PostIdParamDto } from '../core/dto/post-params.dto';
import type { PostDetailResponse } from '../core/dto/post.response';
import { BlogEditingService } from './blog-editing.service';
import { CreatePostDto, UpdatePostDto } from './dto/post-edit.dto';

@ApiTags('Blog')
@Controller('api/internal/posts')
export class BlogEditingController {
  constructor(private readonly editing: BlogEditingService) {}

  /**
   * Create a blog post
   *
   * @remarks
   * Creates a personal post, or an organization post when `organization` (a
   * slug) is given. A personal post needs enough solved problems and no mute.
   * An organization post needs an unmuted administrator with
   * `judge.edit_organization_post` (403 `forbidden`). `globalPost` needs
   * `judge.mark_global_post`, `sticky` needs `judge.pin_post`, and `summary`
   * and `ogImage` need `judge.edit_all_post`. Writes are limited to 10 per hour
   * (429 `rate_limited`), and posts are locked during an official contest.
   */
  @Post()
  create(
    @CurrentAuth() auth: AuthContext,
    @Body() body: CreatePostDto,
  ): Promise<PostDetailResponse> {
    return this.editing.create(auth.principal, body);
  }

  /**
   * Edit a blog post
   *
   * @remarks
   * Allowed for `judge.edit_all_post` holders and the authors. An author of an
   * organization post must also administer it and hold
   * `judge.edit_organization_post`. Send only the fields to change; null is
   * refused. Muted users cannot edit. Changing authors needs
   * `judge.edit_all_post`. A post that a moderator hid becomes visible again
   * only with that permission (403). A moderator who changes only `visible`,
   * `sticky` or `globalPost` skips the write limit.
   */
  @Patch(':id')
  edit(
    @CurrentAuth() auth: AuthContext,
    @Param() { id }: PostIdParamDto,
    @Body(new RefuseNullFieldsPipe()) body: UpdatePostDto,
  ): Promise<PostDetailResponse> {
    return this.editing.edit(auth.principal, id, body);
  }

  /**
   * Delete a blog post
   *
   * @remarks
   * Requires edit rights plus `judge.delete_blogpost`. Deletes the post with
   * its discussion, writes a revision and recomputes the contribution points
   * of the authors and commenters. Returns 204; 403 `forbidden` otherwise.
   */
  @Delete(':id')
  @HttpCode(204)
  delete(
    @CurrentAuth() auth: AuthContext,
    @Param() { id }: PostIdParamDto,
  ): Promise<void> {
    return this.editing.delete(auth.principal, id);
  }
}
