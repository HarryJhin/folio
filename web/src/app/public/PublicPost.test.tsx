// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18next from 'i18next';
import { PublicPost } from './PublicPost';
import '../i18n/register';

beforeAll(() => i18next.changeLanguage('en').then(() => undefined));
afterEach(cleanup);

function article(toc: boolean, date: string | null, sections = 2) {
  return render(<main>
    <PublicPost post={{ date, toc }} lang="en">
      <div className="folio-markdown"><div className="folio-md-segment">
        <h1>Reference</h1>
        <h2 id="user-content-first">First</h2>
        {sections > 1 && <h3 id="user-content-first-2">First</h3>}
        <h4 id="ignored">Details</h4>
      </div></div>
    </PublicPost>
  </main>);
}

describe('public post', () => {
  it('uses the actual H2/H3 targets and places publication data below the title', () => {
    const { container } = article(true, '2027-02-01T05:00:00Z');
    const slot = screen.getByRole('heading', { level: 1 }).nextElementSibling!;
    expect(slot.querySelector('time')?.dateTime).toBe('2027-02-01T05:00:00Z');
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    const panel = slot.querySelector('details')!;
    expect(panel.open).toBe(false);
    fireEvent.click(panel.querySelector('summary')!);
    const links = within(panel).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['#user-content-first', '#user-content-first-2']);
    fireEvent.click(links[1]);
    expect(panel.open).toBe(false);
    expect(document.activeElement).toBe(container.querySelector('h3'));
    expect(links[1].getAttribute('aria-current')).toBe('location');
  });

  it('keeps the last section current when the document ends before that heading can reach the top', async () => {
    article(true, null);
    const main = screen.getByRole('main');
    Object.defineProperties(main, {
      clientHeight: { value: 300 }, scrollHeight: { value: 1000 }, scrollTop: { value: 700 },
    });
    fireEvent.scroll(main);
    await waitFor(() => expect(main.querySelector('nav [aria-current]')?.getAttribute('href')).toBe('#user-content-first-2'));
  });

  it('omits a missing date and hides the outline for a single heading or when disabled', () => {
    for (const [toc, count] of [[true, 1], [false, 2]] as const) {
      const { container, unmount } = article(toc, null, count);
      expect(container.querySelector('details')).toBeNull();
      expect(container.querySelector('time')).toBeNull();
      unmount();
    }
  });
});
