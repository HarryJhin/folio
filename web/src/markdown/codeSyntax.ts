import { tags as t, tagHighlighter, type Tag } from '@lezer/highlight';

/**
 * Which tokens of a fenced code block share a colour, in Live edit and in
 * Reading alike. A role names a colour; each mode maps the roles to its own
 * colour values.
 */
export type CodeSyntaxRole = 'keyword' | 'string' | 'number' | 'comment' | 'func' | 'type' | 'prop' | 'punctuation' | 'invalid';

export const CODE_SYNTAX_TAGS: readonly { tag: Tag | readonly Tag[]; role: CodeSyntaxRole }[] = [
  { tag: [t.keyword, t.moduleKeyword, t.controlKeyword], role: 'keyword' },
  { tag: [t.string, t.special(t.string), t.regexp], role: 'string' },
  { tag: [t.number, t.bool, t.null], role: 'number' },
  { tag: [t.comment, t.lineComment, t.blockComment], role: 'comment' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], role: 'func' },
  { tag: [t.typeName, t.className, t.namespace], role: 'type' },
  { tag: [t.propertyName, t.attributeName], role: 'prop' },
  { tag: [t.operator, t.punctuation, t.bracket], role: 'punctuation' },
  { tag: t.invalid, role: 'invalid' },
];

/** A token gets the class `folio-syn-<role>`. */
export const codeSyntaxHighlighter = tagHighlighter(CODE_SYNTAX_TAGS.map(({ tag, role }) => ({ tag, class: `folio-syn-${role}` })));
