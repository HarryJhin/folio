export type ThemeMode = 'light' | 'dark' | 'system';
export const THEME_KEY = 'folio:theme';

export const SITE_THEME_META_NAME = 'folio-site-theme';

let pinned: 'light' | 'dark' | null = null;
let chosen: ThemeMode = 'system';

/** The reader's own choice. While a public site pins a theme (pinSiteTheme), that theme is shown instead. */
export function applyTheme(theme: ThemeMode) {
  chosen = theme;
  writeTheme(pinned ?? theme);
}

/** A public site whose .folio/site.json sets `theme` shows it whatever the visitor chose or the system prefers; null hands the page back to that choice. */
export function pinSiteTheme(theme: 'light' | 'dark' | null) {
  pinned = theme;
  writeTheme(theme ?? chosen);
}

/** The dark theme-color precedes the light fallback in both HTML entry points. */
function writeTheme(theme: ThemeMode) {
  const root = document.documentElement;
  const darkColor = document.querySelector<HTMLMetaElement>('#dark-theme-color');
  if (theme === 'dark' || theme === 'light') {
    root.dataset.theme = theme;
    darkColor?.setAttribute('media', theme === 'dark' ? 'all' : 'not all');
  } else {
    root.removeAttribute('data-theme');
    darkColor?.setAttribute('media', '(prefers-color-scheme: dark)');
  }
}

export function restoreTheme() {
  // A public site's pinned theme arrives in the HTML shell (server/pageMeta.ts pinShellTheme), which already carries it on <html>.
  const site = document.querySelector<HTMLMetaElement>(`meta[name="${SITE_THEME_META_NAME}"]`)?.content;
  if (site === 'light' || site === 'dark') pinned = site;
  try {
    applyTheme(JSON.parse(localStorage.getItem(THEME_KEY) ?? 'null'));
  } catch {
    applyTheme('system');
  }
}
