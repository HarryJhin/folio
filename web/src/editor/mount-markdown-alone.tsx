/** Test helper: draws the Markdown of a block widget without the editor's app around it. */
import { MemoryRouter } from 'react-router';
import { Markdown } from '../markdown';
import type { MountMarkdown } from './markdown-widget';
import { mountReact, unmountReact } from './react-host';

export const mountMarkdownAlone = (space: string, pagePath: string): MountMarkdown => (host, source, options) => {
  if (source === null) return unmountReact(host);
  mountReact(host, <MemoryRouter><Markdown markdown={source} space={space} pagePath={pagePath} {...options} /></MemoryRouter>);
};
