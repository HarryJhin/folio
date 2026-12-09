import { attachmentUrl, type AttachmentContext } from '@shared/attachmentUrls';
import { visit } from 'unist-util-visit';
import type { Root, Element } from 'hast';
import { parseFolioLink } from './folioLinks';
import type { WikilinkContext } from './wikilinks';
import { dirOf, isExternalUrl, isMarkdownPath, isPageLinkPath, resolveRelativePath, splitFragment } from './resolvePath';

export interface RelativeLinksOptions extends AttachmentContext {
  /** Path of the page being rendered, relative to the space root. */
  pagePath: string;
  /**
   * Round 8: set only on the public /share/:token route. /files/<space>/...
   * is role-guarded (needs a session cookie) — SERVER now also accepts
   * ?share=<token> there, so every /files/... URL this plugin produces
   * (image src, and now non-markdown link href — see below) gets that query
   * appended when a guest with no session is the one rendering the page.
   * undefined for every other caller (the normal authenticated reading view
   * and the editor's reading mode), which needs nothing appended — the
   * request already carries a cookie.
   */
  shareToken?: string;
  /**
   * The page's index metadata (wikilinks.ts). When ready, an image or file link that the index resolved by NAME
   * (Obsidian: `![](x.png)` finding `Attachments/x.png`) is served from the resolved path, not the path as written.
   */
  wikilinks?: WikilinkContext;
  pageUrl?: (id: string, targetSpace?: string) => string;
}

/**
 * Rehype plugin:
 * - rewrites relative <img src> to the static file route (/files/<space>/<resolved>);
 * - marks relative <a href> that point at another markdown page with
 *   data-folio-link="<resolved path>" so the reading container can intercept
 *   the click and route in-app instead of doing a full page navigation;
 * - rewrites relative <a href> that point at anything else (a linked PDF,
 *   export, etc. living next to the page) to the SAME /files/<space>/...
 *   route as images — round 8: these were previously left as bare relative
 *   hrefs, which only ever happened to work by accident nowhere (the page
 *   itself is served from a client-routed /s/<space>/p/<id> URL with no
 *   relation to the file's real location, so the browser's own relative
 *   resolution never pointed at the right place);
 * - external links get target="_blank" rel="noopener noreferrer";
 * - round 25: so does that same rewritten /files/... link — it's a real
 *   download/new-tab destination (an uploaded file, never another Folio
 *   page: those go through the isMarkdownPath branch below instead, as an
 *   in-app data-folio-link navigation, not a plain href), so it gets the
 *   identical "leaves the current page" treatment as an external link.
 *   This is shared by every caller of renderMarkdownToHtml (see pipeline.ts),
 *   which covers both the reading view and the editor's hover link-preview
 *   card (link-preview.tsx renders a previewed page's body through this same
 *   <Markdown> pipeline) — one fix here reaches both surfaces.
 */
export function rehypeRelativeLinks(options: RelativeLinksOptions) {
  const { space, pagePath, shareToken, wikilinks, pageUrl } = options;
  const filesUrl = (path: string) => attachmentUrl(`/files/${space}/${path}`, options);
  const attachment = wikilinks?.status === 'ready' ? wikilinks.resolveAttachment : undefined;
  return (tree: Root) => {
    visit(tree, 'element', (node: Element) => {
      if (node.tagName === 'img') {
        const src = node.properties.src;
        if (typeof src === 'string') node.properties.src = attachmentUrl(src, options);
        if (
          typeof src === 'string' &&
          src &&
          !isExternalUrl(src) &&
          !src.startsWith('data:') &&
          !src.startsWith('/')
        ) {
          const { path } = splitFragment(src);
          // A bare name may live elsewhere (`![[x.png]]` in `attachments/`): until the index answers, no request is
          // better than a wasted 404; the render after the answer sets the real src.
          if (wikilinks?.status === 'pending' && !path.includes('/')) {
            delete node.properties.src;
            node.properties.dataFolioPendingSrc = '';
            return;
          }
          const resolved = attachment?.(path) ?? resolveRelativePath(pagePath, path);
          node.properties.src = filesUrl(resolved);
        }
        return;
      }

      if (node.tagName === 'a') {
        const href = node.properties.href;
        if (typeof href !== 'string' || !href) return;

        const scoped = attachmentUrl(href, options);
        if (scoped !== href) {
          node.properties.href = scoped;
          return;
        }
        const authored = splitFragment(href);
        // A signed-in reader's catalog can map a local name across spaces.
        // Wait for that answer before exposing a clickable local destination.
        if (wikilinks?.status === 'pending' && !shareToken && !pageUrl &&
            authored.path && !isExternalUrl(href) && !node.properties.dataFolioNav) {
          node.tagName = 'span';
          delete node.properties.href;
          return;
        }
        const sharedAppLink = shareToken && parseFolioLink(href, options.origin);
        const lookupPath = sharedAppLink ? href.split('#')[0] : authored.path;
        const mapped = wikilinks?.status === 'ready' ? wikilinks.resolveMappedMarkdown?.(lookupPath) : undefined;
        if ((mapped !== undefined && !isExternalUrl(href)) || sharedAppLink) {
          if (mapped) {
            const url = pageUrl?.(mapped.id, mapped.space) ?? `/s/${encodeURIComponent(mapped.space ?? space)}/p/${encodeURIComponent(mapped.id)}`;
            node.properties.href = url + authored.hash;
            node.properties.dataFolioNav = url + authored.hash;
          } else {
            node.tagName = 'span';
            delete node.properties.href;
          }
          return;
        }
        if (isExternalUrl(href)) {
          // The sanitizer knows the schemes in lower case only.
          node.properties.href = href.replace(/^[^:/]+:/, scheme => scheme.toLowerCase());
          node.properties.target = '_blank';
          node.properties.rel = ['noopener', 'noreferrer'];
          return;
        }

        if (href.startsWith('#')) return; // same-page anchor, leave alone
        if (href.startsWith('/')) return; // app-absolute (/a/... asset, app route) — already correct

        const { path, hash } = splitFragment(href);
        if (!path) return;
        const resolved = resolveRelativePath(pagePath, path);
        if (isMarkdownPath(path)) {
          node.properties.dataFolioLink = resolved;
          return;
        }
        if (isPageLinkPath(path)) {
          // No extension at all: a page (`../getting-started`, resolved with
          // `.md` by /api/resolve) or a plain file (`../LICENSE`, `Makefile`).
          // <Markdown>'s click handler asks for the page first and, when there
          // is none, opens the file link below exactly as before.
          node.properties.dataFolioLink = resolved;
          node.properties.dataFolioFile = '';
        }
        // A real file (pdf/zip/etc.), not another Folio page — opens outside
        // the SPA, same as an external link (round 25).
        node.properties.href = filesUrl(attachment?.(path) ?? resolved) + hash;
        node.properties.target = '_blank';
        node.properties.rel = ['noopener', 'noreferrer'];
      }
    });
  };
}

// Re-exported for callers that need the directory of the current page
// without depending on the rest of the pipeline (e.g. tests).
export { dirOf };
