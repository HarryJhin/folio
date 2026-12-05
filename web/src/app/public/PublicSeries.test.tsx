// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18next from 'i18next';
import { MemoryRouter } from 'react-router';
import type { PageDoc } from '@shared/contracts';
import { PublicPost } from './PublicPost';
import '../i18n/register';

beforeAll(() => i18next.changeLanguage('en').then(() => undefined));
afterEach(cleanup);

const SERIES: NonNullable<PageDoc['publicSeries']> = {
  parent: { id: 'course', title: 'Course' },
  pages: [{ id: 'one', title: 'Lesson one' }, { id: 'two', title: 'Lesson two' }, { id: 'three', title: 'Lesson three' }],
};
const pageUrl = (id: string) => `/p/${id}`;

function lesson(pageId: string) {
  return render(<MemoryRouter><main>
    <PublicPost key={pageId} pageId={pageId} series={SERIES} pageUrl={pageUrl} lang="en">
      <div className="folio-markdown"><div className="folio-md-segment"><h1>Lesson</h1><p>Text</p></div></div>
    </PublicPost>
  </main></MemoryRouter>);
}

describe('public series', () => {
  it('puts the series under the title with its parent, position and neighbours, the list folded', () => {
    lesson('two');
    const nav = screen.getByRole('heading', { level: 1 }).nextElementSibling!.querySelector('nav')!;
    expect(nav.getAttribute('aria-label')).toBe('Series');
    const box = within(nav);
    expect(box.getByRole('link', { name: 'Course' }).getAttribute('href')).toBe('/p/course');
    expect(nav.textContent).toContain('2/3');
    expect(box.getByRole('link', { name: 'Previous post: Lesson one' }).getAttribute('href')).toBe('/p/one');
    expect(box.getByRole('link', { name: 'Next post: Lesson three' }).getAttribute('href')).toBe('/p/three');
    expect(box.queryByRole('list')).toBeNull();
    expect(box.getByRole('button', { name: 'Show list' }).getAttribute('aria-expanded')).toBe('false');
  });

  it('lists every page in order and marks the current one, and keeps the list open on the next page', () => {
    const first = lesson('two');
    fireEvent.click(screen.getByRole('button', { name: 'Show list' }));
    const items = within(screen.getByRole('list')).getAllByRole('listitem');
    expect(items.map((item) => item.textContent)).toEqual(['Lesson one', 'Lesson two', 'Lesson three']);
    const current = within(items[1]).getByRole('link');
    expect(current.getAttribute('aria-current')).toBe('page');
    expect(current.getAttribute('href')).toBe('/p/two');
    expect(within(items[2]).getByRole('link').getAttribute('aria-current')).toBeNull();
    expect(within(items[2]).getByRole('link').getAttribute('href')).toBe('/p/three');
    const hide = screen.getByRole('button', { name: 'Hide list' });
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('list').compareDocumentPosition(hide) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    first.unmount();

    lesson('three');
    expect(screen.getByRole('list')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Hide list' }));
    expect(screen.queryByRole('list')).toBeNull();
  });

  it('has no link before the first page or after the last', () => {
    const { unmount } = lesson('one');
    const box = () => within(screen.getByRole('navigation', { name: 'Series' }));
    expect(box().queryByRole('link', { name: /^Previous post/ })).toBeNull();
    expect(box().getByRole('link', { name: /^Next post/ })).toBeTruthy();
    unmount();
    lesson('three');
    expect(box().queryByRole('link', { name: /^Next post/ })).toBeNull();
    expect(box().getByRole('link', { name: /^Previous post/ })).toBeTruthy();
  });

  it('ends the page with a card for the previous page and one for the next, each with its title', () => {
    lesson('two');
    const end = document.querySelector('.folio-markdown')!.lastElementChild!;
    const cards = within(end as HTMLElement).getAllByRole('link');
    expect(cards.map((card) => [card.textContent, card.getAttribute('href')])).toEqual([
      ['Previous post Lesson one', '/p/one'],
      ['Next post Lesson three', '/p/three'],
    ]);
    expect(screen.getByRole('link', { name: 'Previous post Lesson one' })).toBe(cards[0]);
    expect(screen.getByRole('link', { name: 'Next post Lesson three' })).toBe(cards[1]);
  });

  it('titles each card with a level-three heading that the outline leaves out', () => {
    render(<MemoryRouter><main>
      <PublicPost pageId="two" series={SERIES} pageUrl={pageUrl} lang="en" post={{ date: '2026-12-01T00:00:00.000Z', toc: true }}>
        <div className="folio-markdown"><div className="folio-md-segment">
          <h1>Lesson</h1><h2 id="setup">Setup</h2><p>Text</p><h2 id="result">Result</h2><p>Text</p>
        </div></div>
      </PublicPost>
    </main></MemoryRouter>);
    const end = document.querySelector('.folio-markdown')!.lastElementChild as HTMLElement;
    expect(within(end).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['Lesson one', 'Lesson three']);
    const outline = Array.from(document.querySelectorAll('.folio-post-toc nav a'));
    expect(outline.map((link) => link.textContent)).toEqual(['Setup', 'Result']);
  });

  it('shows only the next card on the first page, in its own place, and only the previous card on the last', () => {
    const { unmount } = lesson('one');
    const cells = () => Array.from(document.querySelector('.folio-markdown')!.lastElementChild!.firstElementChild!.children);
    expect(cells().map((cell) => cell.textContent)).toEqual(['', 'Next post Lesson two']);
    unmount();
    lesson('three');
    expect(cells().map((cell) => cell.textContent)).toEqual(['Previous post Lesson two', '']);
  });

  it('keeps the cards at the end when the body renders more after them', async () => {
    lesson('two');
    const root = document.querySelector('.folio-markdown')!;
    const cards = root.lastElementChild!;
    const late = document.createElement('p');
    root.append(late);
    await Promise.resolve();
    expect(root.lastElementChild).toBe(cards);
    expect(late.nextElementSibling).toBe(cards);
  });
});
