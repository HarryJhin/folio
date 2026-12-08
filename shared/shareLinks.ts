export function sharedPageHref(token: string, pageId?: string, asGuest = false): string {
  const root = `/share/${encodeURIComponent(token)}`;
  const page = pageId ? `${root}/p/${encodeURIComponent(pageId)}` : root;
  return asGuest ? `${page}?as=guest` : page;
}
