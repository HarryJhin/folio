import { calloutDisplayName } from './alerts';
import { stripFrontmatter } from './frontmatter';
import { parseMarkdownBody } from './headings';
import { notesFromTree, type NoteEntry, type NotePreview } from './notesFromTree';

export type { NoteEntry, NoteKind } from './notesFromTree';

export function localizeNotes(notes: NotePreview[]): NoteEntry[] {
  return notes.map(note => {
    if (!note.emptyCalloutType) return note;
    const { emptyCalloutType, ...entry } = note;
    return { ...entry, text: calloutDisplayName(emptyCalloutType) };
  });
}

export function extractNotes(markdown: string): NoteEntry[] {
  const body = stripFrontmatter(markdown);
  return localizeNotes(notesFromTree(parseMarkdownBody(body), markdown.length - body.length));
}
