/**
 * Code blocks in the reading view: a header row with the fence's language, a
 * copy button in the top right corner of each block, and syntax colours for a
 * fenced block whose language CodeMirror knows (the same parsers and the same
 * match on the fence's info string as Live edit). All of it works on the DOM
 * after the page is drawn: the HTML the pipeline returns stays plain, so a copy
 * of that HTML carries neither the header, the button nor the colours.
 *
 * Each language's parser loads on first use only. Until it arrives, or if it
 * cannot load, the block keeps its plain text.
 */
import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightCode } from '@lezer/highlight';
import { codeSyntaxHighlighter } from './codeSyntax';

const COPIED_MS = 1500;
const SVG_NS = 'http://www.w3.org/2000/svg';

export interface CodeCopyLabels {
  copy: string;
  copied: string;
}

function ownCodeBlocks(root: HTMLElement): HTMLPreElement[] {
  const owner = root.matches('.folio-md-segment') ? '.folio-md-segment' : '.folio-markdown';
  return Array.from(root.querySelectorAll<HTMLPreElement>('.folio-md-segment pre')).filter(pre => pre.closest(owner) === root);
}

function fenceLanguage(code: Element): string | null {
  for (const name of Array.from(code.classList)) {
    if (name.startsWith('language-') && name.length > 'language-'.length) return name.slice('language-'.length);
  }
  return null;
}

/** The block's text as written: the renderer ends every fenced block with a line break the author did not type. */
export function codeBlockText(pre: HTMLPreElement): string {
  return (pre.textContent ?? '').replace(/\n$/, '');
}

export function clipboardWritable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function';
}

function icon(kind: 'copy' | 'check'): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const shapes: [string, Record<string, string>][] =
    kind === 'copy'
      ? [
          ['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }],
          ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
        ]
      : [['path', { d: 'M20 6 9 17l-5-5' }]];
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

function showState(button: HTMLButtonElement, copied: boolean): void {
  const label = (copied ? button.dataset.labelCopied : button.dataset.labelCopy) ?? '';
  button.toggleAttribute('data-copied', copied);
  button.setAttribute('aria-label', label);
  button.title = label;
  button.replaceChildren(icon(copied ? 'check' : 'copy'));
}

function wrapperOf(pre: HTMLPreElement): HTMLElement {
  const parent = pre.parentElement;
  if (parent?.classList.contains('folio-code-block')) return parent;
  const wrap = document.createElement('div');
  wrap.className = 'folio-code-block';
  pre.replaceWith(wrap);
  wrap.append(pre);
  return wrap;
}

function showLanguage(wrap: HTMLElement, pre: HTMLPreElement, language: string): void {
  wrap.dataset.language = language;
  let header = wrap.querySelector<HTMLElement>(':scope > .folio-code-header');
  if (!header) {
    header = document.createElement('div');
    header.className = 'folio-code-header';
    header.setAttribute('data-reading-chrome', '');
    wrap.insertBefore(header, pre);
  }
  header.dataset.language = language;
}

export function configureCodeCopyButton(button: HTMLButtonElement, labels: CodeCopyLabels): void {
  button.type = 'button';
  button.className = 'folio-code-copy';
  button.setAttribute('data-code-copy', '');
  button.setAttribute('data-reading-chrome', '');
  button.dataset.labelCopy = labels.copy;
  button.dataset.labelCopied = labels.copied;
  showState(button, button.hasAttribute('data-copied'));
}

function showCopyButton(wrap: HTMLElement, pre: HTMLPreElement, labels: CodeCopyLabels): void {
  wrap.setAttribute('data-copy', '');
  const button = wrap.querySelector<HTMLButtonElement>(':scope > .folio-code-copy') ?? document.createElement('button');
  configureCodeCopyButton(button, labels);
  if (!button.parentElement) wrap.insertBefore(button, pre);
}

function removeCopyButton(wrap: HTMLElement): void {
  wrap.removeAttribute('data-copy');
  wrap.querySelector(':scope > .folio-code-copy')?.remove();
}

/**
 * Puts each block of this page that names a language or gets a copy button in
 * a `.folio-code-block` wrapper, with the header and the button before the
 * `<pre>`. A block whose fence names a language gets a header row that shows
 * that name as written; the name is drawn by CSS from `data-language`, so it is
 * no text of the page: a selection, a copy or a comment never takes it in. The
 * copy button sits outside the `<pre>`'s horizontal scroll. Without
 * `copyLabels`, or without the clipboard API (a page that is not a secure
 * context, such as plain http on a host other than localhost), the block has no
 * button. Safe to call again on the same DOM.
 */
export function attachCodeBlockChrome(root: HTMLElement, copyLabels: CodeCopyLabels | null): void {
  const copyable = copyLabels !== null && clipboardWritable();
  for (const pre of ownCodeBlocks(root)) {
    const code = pre.querySelector(':scope > code');
    const language = code ? fenceLanguage(code) : null;
    const wrapped = pre.parentElement?.classList.contains('folio-code-block') ?? false;
    if (!language && !copyable && !wrapped) continue;
    const wrap = wrapperOf(pre);
    if (language) showLanguage(wrap, pre, language);
    if (copyable) showCopyButton(wrap, pre, copyLabels);
    else removeCopyButton(wrap);
  }
}

const revertTimers = new WeakMap<HTMLButtonElement, ReturnType<typeof setTimeout>>();

/** The click on a copy button: the block's text to the clipboard, then a check mark for a moment. A refused write changes nothing. */
export async function copyCodeBlock(button: HTMLButtonElement, text?: string): Promise<void> {
  if (!clipboardWritable()) return;
  if (text === undefined) {
    const pre = button.parentElement?.querySelector<HTMLPreElement>(':scope > pre');
    if (!pre) return;
    text = codeBlockText(pre);
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    return;
  }
  clearTimeout(revertTimers.get(button));
  showState(button, true);
  revertTimers.set(
    button,
    setTimeout(() => {
      revertTimers.delete(button);
      if (button.isConnected) showState(button, false);
    }, COPIED_MS),
  );
}

/** Colours every fenced block of this page whose language is known. Blocks already coloured are left alone. */
export async function highlightCodeBlocks(root: HTMLElement): Promise<void> {
  const pending: { code: HTMLElement; language: string }[] = [];
  for (const pre of ownCodeBlocks(root)) {
    const code = pre.querySelector<HTMLElement>(':scope > code');
    const language = code && !code.hasAttribute('data-highlighted') ? fenceLanguage(code) : null;
    if (code && language) pending.push({ code, language });
  }
  for (const { code, language } of pending) {
    const description = LanguageDescription.matchLanguageName(languages, language, true);
    if (!description) continue;
    try {
      const support = description.support ?? (await description.load());
      if (!code.isConnected || code.hasAttribute('data-highlighted')) continue;
      const text = code.textContent ?? '';
      const tree = support.language.parser.parse(text);
      const fragment = document.createDocumentFragment();
      highlightCode(
        text,
        tree,
        codeSyntaxHighlighter,
        (piece, classes) => {
          if (!classes) {
            fragment.append(piece);
            return;
          }
          const span = document.createElement('span');
          span.className = classes;
          span.textContent = piece;
          fragment.append(span);
        },
        () => fragment.append('\n'),
      );
      code.replaceChildren(fragment);
      code.setAttribute('data-highlighted', '');
    } catch {
      // The language could not be loaded or parsed: the block stays plain.
    }
  }
}
