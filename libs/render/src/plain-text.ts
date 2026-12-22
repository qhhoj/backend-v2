import type MarkdownIt from 'markdown-it';
import { parseUserMarkdown } from './markdown';

const wordsOf = ({ type, content, children }: MarkdownIt.Token): string => {
  if (children) return children.map(wordsOf).join('');
  return type === 'softbreak' || type === 'hardbreak' ? ' ' : content;
};

/**
 * What a text of the `user` style says, on one line and without markup, for a
 * place that shows no HTML. Code and formulas stay as written.
 */
export const plainText = (markdown: string): string =>
  parseUserMarkdown(markdown)
    .map(wordsOf)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
