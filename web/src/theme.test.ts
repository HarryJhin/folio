// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { applyTheme, pinSiteTheme, restoreTheme } from './theme';

afterEach(() => {
  pinSiteTheme(null);
  applyTheme('system');
  document.head.replaceChildren();
});

it("a theme pinned by a public site wins over the reader's choice until it is released", () => {
  applyTheme('dark');
  pinSiteTheme('light');
  expect(document.documentElement.dataset.theme).toBe('light');
  applyTheme('system');
  expect(document.documentElement.dataset.theme).toBe('light');
  pinSiteTheme(null);
  expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
});

it("restoreTheme takes a public site's theme from the HTML shell before the first paint", () => {
  document.head.innerHTML = '<meta name="folio-site-theme" content="dark">';
  restoreTheme();
  expect(document.documentElement.dataset.theme).toBe('dark');
});
