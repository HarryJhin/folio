// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { Markdown } from './index';
import { rangesInRendered } from '../editor/comment-reading';
import en from './i18n/en.json';

const SOURCE = 'const answer = 42;\nconsole.log(answer);';

function renderMarkdown(markdown: string) {
  return render(
    <MemoryRouter>
      <Markdown markdown={markdown} space="eng" pagePath="a.md" />
    </MemoryRouter>,
  );
}

function stubClipboard(writeText: (text: string) => Promise<void> = () => Promise.resolve()) {
  const spy = vi.fn(writeText);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: spy } });
  return spy;
}

afterEach(() => {
  cleanup();
  delete (navigator as { clipboard?: unknown }).clipboard;
});

describe('code blocks in the reading view', () => {
  it('copies the code as written and shows that it did, then offers to copy again', async () => {
    const writeText = stubClipboard();
    const { container } = renderMarkdown(`Intro\n\n\`\`\`js\n${SOURCE}\n\`\`\`\n`);
    const button = container.querySelector<HTMLButtonElement>('.folio-code-block > button')!;
    expect(button.getAttribute('aria-label')).toBe(en.code.copy);

    fireEvent.click(button);

    await waitFor(() => expect(button.getAttribute('aria-label')).toBe(en.code.copied));
    expect(writeText).toHaveBeenCalledWith(SOURCE);
    await waitFor(() => expect(button.getAttribute('aria-label')).toBe(en.code.copy), { timeout: 3000 });
  });

  it('colours a block whose language is known and leaves the others as plain text', async () => {
    stubClipboard();
    const { container } = renderMarkdown(`\`\`\`js\n${SOURCE}\n\`\`\`\n\n\`\`\`nosuchlanguage\n${SOURCE}\n\`\`\`\n\n\`\`\`\n${SOURCE}\n\`\`\`\n`);
    const [known, unknown, bare] = Array.from(container.querySelectorAll('pre > code'));

    await waitFor(() => expect(known.querySelector('.folio-syn-keyword')?.textContent).toBe('const'));
    expect(known.textContent).toBe(`${SOURCE}\n`);
    expect(unknown.children).toHaveLength(0);
    expect(bare.children).toHaveLength(0);
  });

  it('adds no copy button when the caller turns it off, and still colours the code', async () => {
    stubClipboard();
    const { container } = render(
      <MemoryRouter>
        <Markdown markdown={`\`\`\`js\n${SOURCE}\n\`\`\`\n`} space="eng" pagePath="a.md" codeCopy={false} />
      </MemoryRouter>,
    );

    await waitFor(() => expect(container.querySelector('.folio-syn-keyword')?.textContent).toBe('const'));
    expect(container.querySelector('.folio-code-copy')).toBeNull();
  });

  it('names the language the fence gives, as written, and keeps the name out of the page text', () => {
    const markdown = `Intro here\n\n\`\`\`python\nanswer = 42\n\`\`\`\n\n\`\`\`nosuchlanguage\n${SOURCE}\n\`\`\`\n\n\`\`\`\n${SOURCE}\n\`\`\`\n`;
    const { container } = renderMarkdown(markdown);
    const languageOf = (pre: Element) => pre.closest('.folio-code-block')?.querySelector(':scope > .folio-code-header')?.getAttribute('data-language') ?? null;
    const [typed, unknown, bare] = Array.from(container.querySelectorAll('pre'));

    expect(languageOf(typed)).toBe('python');
    expect(languageOf(unknown)).toBe('nosuchlanguage');
    expect(languageOf(bare)).toBeNull();

    const root = container.querySelector<HTMLElement>('.folio-markdown')!;
    const across = rangesInRendered(root, markdown, [{ id: 'c', from: markdown.indexOf('here'), to: markdown.indexOf(' = 42') }]);
    expect(across.get('c')?.toString()).toContain('answer');
    expect(across.get('c')?.toString()).not.toContain('python');
  });

  it('adds no copy button where the page cannot write to the clipboard', () => {
    const { container } = renderMarkdown(`\`\`\`js\n${SOURCE}\n\`\`\`\n`);
    expect(container.querySelector('pre')).not.toBeNull();
    expect(container.querySelector('.folio-code-copy')).toBeNull();
  });
});
