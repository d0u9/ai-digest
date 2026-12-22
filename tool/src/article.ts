// What identifies an article (DESIGN 5.5), and the site it is on.

import { sha256 } from "./text.ts";

const TRACKING = /^(utm_.*|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|spm|yclid|_hsenc|_hsmi|igshid|ref_src)$/;

/** Lower-cased scheme and host, no default port, no fragment, no tracking
 * parameters, the rest sorted. A link that does not parse is kept as given. */
export function normaliseUrl(url: string): string {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return url.trim();
  }
  u.hash = "";
  const kept = [...u.searchParams].filter(([k]) => !TRACKING.test(k.toLowerCase()));
  kept.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0));
  u.search = new URLSearchParams(kept).toString();
  return u.toString();
}

export function articleId(url: string, feed = "", title = "", published = ""): string {
  const key = url ? normaliseUrl(url) : [feed, title, published].join("\n");
  return sha256(key).slice(0, 12);
}

/** The host of a link, without `www.`. */
export function site(url: string | undefined | null): string {
  try {
    const host = new URL(url ?? "").hostname.toLowerCase();
    return host.startsWith("www.") ? host.slice(4) : host;
  } catch {
    return "";
  }
}
