import { stripFrontmatter } from '../../markdown/frontmatter';
import { headingsFromTree, parseMarkdownBody } from '../../markdown/headings';
import { notesFromTree } from '../../markdown/notesFromTree';
import { todosFromTree } from '../../markdown/todos';

export function analyzeOutline(markdown: string) {
  const body = stripFrontmatter(markdown);
  const shift = markdown.length - body.length;
  const tree = parseMarkdownBody(body);
  return {
    headings: headingsFromTree(tree).map(({ level, text, slug }) => ({ level, text, slug })),
    notes: notesFromTree(tree, shift),
    todos: todosFromTree(tree, body, shift),
  };
}

export type OutlineAnalysis = ReturnType<typeof analyzeOutline>;
export function tryAnalyzeOutline(markdown: string): OutlineAnalysis | null {
  try {
    return analyzeOutline(markdown);
  } catch {
    return null;
  }
}

export interface OutlineRequest { id: number; markdown: string }
export interface OutlineResponse { id: number; analysis: OutlineAnalysis | null }
