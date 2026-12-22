import { renderField } from '../../problems/editing/problem-markup';

/**
 * Posting, editing and preview share this renderer. It shows raw HTML as text.
 */
export const renderCommentBody = (body: string): string =>
  renderField(body, 'user', 'body');
