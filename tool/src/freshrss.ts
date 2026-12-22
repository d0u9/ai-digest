// The source freshrss: one account's articles from a FreshRSS instance, over its
// Google Reader API.
//
// The password is read from /secrets/freshrss/<account>, never from an argument
// or the environment: arguments are visible to every user on the machine.

import path from "node:path";
import { decodeHTML } from "entities";
import { Parser } from "htmlparser2";
import { articleId, site } from "./article.ts";
import { dirs } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readText } from "./files.ts";
import { defaultOf } from "./defaults.ts";
import { flag, listOf, matching, name, optional, required, text, whole } from "./fields.ts";
import type { Spooled } from "./spool.ts";
import type { SourceKind } from "./sources.ts";

const READING_LIST = "user/-/state/com.google/reading-list";
const READ_STATE = "user/-/state/com.google/read";

/** A FreshRSS instance, over its Google Reader API. */
export interface Freshrss {
  url: string;
  /** Seconds for one request. */
  timeout: number;
  /** How much of an article's text is kept. */
  max_chars: number;
  unread_only: boolean;
}

export interface FreshrssChannel {
  /** Whose articles; also the name of the file with the password. */
  account: string;
  /** Feeds by title, or sites by domain, whose articles are left out. */
  skip_feeds: string[];
}

/** What the Google Reader API returns for one item; only the fields used. */
export interface Item {
  title?: string;
  published?: number;
  author?: string;
  canonical?: { href?: string }[];
  alternate?: { href?: string }[];
  origin?: { title?: string; htmlUrl?: string };
  content?: { content?: string };
  summary?: { content?: string };
}

const SKIP_TAGS = new Set(["script", "style", "noscript", "template"]);
const BLOCK_TAGS = new Set([
  "p", "div", "br", "li", "ul", "ol", "tr", "table", "section", "article", "blockquote",
  "pre", "h1", "h2", "h3", "h4", "h5", "h6", "figure", "figcaption", "hr",
]);

/** HTML to plain text: block elements become line breaks, scripts and styles
 * are dropped, and every other tag is removed with its text kept. */
export function toText(fragment: string): string {
  const parts: string[] = [];
  let skipping = 0;
  const parser = new Parser({
    onopentagname(name) {
      if (SKIP_TAGS.has(name)) skipping++;
      else if (BLOCK_TAGS.has(name)) parts.push("\n");
    },
    onclosetag(name) {
      if (SKIP_TAGS.has(name)) skipping = Math.max(0, skipping - 1);
      else if (BLOCK_TAGS.has(name)) parts.push("\n");
    },
    ontext(text) {
      if (!skipping) parts.push(text);
    },
  }, { decodeEntities: true });
  parser.write(fragment);
  parser.end();
  const lines = parts.join("").split("\n").map((l) => l.replace(/[ \t\r\f\v ]+/g, " ").trim());
  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

class Client {
  private readonly api: string;
  private readonly timeout: number;
  private token = "";

  constructor(base: string, timeout: number) {
    this.api = base.replace(/\/+$/, "") + "/api/greader.php";
    this.timeout = timeout;
  }

  private async open(url: string, init: RequestInit = {}): Promise<string> {
    const where = url.split("?")[0];
    let response: Response;
    try {
      response = await fetch(url, { ...init, signal: AbortSignal.timeout(this.timeout * 1000) });
    } catch (e) {
      throw new Failure(`${where}: ${(e as Error).cause ?? (e as Error).message}`);
    }
    const body = await response.text();
    if (!response.ok) throw new Failure(`${where}: HTTP ${response.status} ${body.trim().slice(0, 200)}`);
    return body;
  }

  async login(user: string, password: string): Promise<void> {
    const body = await this.open(this.api + "/accounts/ClientLogin", {
      method: "POST",
      body: new URLSearchParams({ Email: user, Passwd: password }),
    });
    const line = body.split("\n").find((l) => l.startsWith("Auth="));
    if (!line) throw new Failure("FreshRSS login returned no Auth token");
    this.token = line.slice("Auth=".length);
  }

  /** Every item FreshRSS stored after `since` (epoch seconds), oldest first. */
  async *items(since: number, unreadOnly: boolean): AsyncGenerator<Item> {
    const params = new URLSearchParams({ output: "json", n: String(defaultOf<number>("freshrss", "page")), ot: String(since), r: "o" });
    if (unreadOnly) params.set("xt", READ_STATE);
    const url = `${this.api}/reader/api/0/stream/contents/${encodeURIComponent(READING_LIST).replaceAll("%2F", "/")}`;
    for (;;) {
      const page = JSON.parse(await this.open(`${url}?${params}`, {
        headers: { Authorization: `GoogleLogin auth=${this.token}` },
      })) as { items?: Item[]; continuation?: string };
      yield* page.items ?? [];
      if (!page.continuation) return;
      params.set("c", page.continuation);
    }
  }
}

function firstHref(item: Item): string {
  for (const links of [item.canonical, item.alternate]) {
    const href = links?.find((l) => l.href)?.href;
    if (href) return href;
  }
  return "";
}

export function record(item: Item, maxChars: number): Omit<Spooled, "status"> {
  const url = firstHref(item);
  const feed = decodeHTML(item.origin?.title ?? "");
  const title = decodeHTML(item.title ?? "");
  const published = item.published ? new Date(item.published * 1000).toISOString() : "";
  let text = toText((item.content ?? item.summary)?.content ?? "");
  if (maxChars && text.length > maxChars) text = text.slice(0, maxChars).trimEnd() + " …";
  return {
    article: articleId(url, feed, title, published),
    title, url, feed,
    site: site(url) || site(item.origin?.htmlUrl),
    published,
    author: item.author ?? "",
    text,
  };
}

/**
 * Whether an article comes from a skipped feed or a skipped site. An entry is
 * a feed's exact title, or a domain: every article whose link or whose feed's
 * site is on that domain or under it, whatever the feed is called -- one entry
 * for all of a site's feeds.
 */
export function isSkipped(item: Item, article: { feed: string; url: string }, skip: string[]): boolean {
  if (skip.includes(article.feed)) return true;
  const hosts = [site(article.url), site(item.origin?.htmlUrl)].filter(Boolean);
  const domains = skip.filter((e) => e.includes(".") && !e.includes(" ")).map((e) => e.toLowerCase());
  return hosts.some((h) => domains.some((d) => h === d || h.endsWith("." + d)));
}

function readPassword(account: string): string {
  const file = path.join(dirs.secrets, "freshrss", account);
  const password = readText(file);
  if (!password) throw new Failure(`${file} is missing or empty; mount the account's FreshRSS password there`);
  return password;
}

/** What the source asks FreshRSS, for tests to answer in its place. */
export interface Api {
  login(user: string, password: string): Promise<void>;
  items(since: number, unreadOnly: boolean): AsyncIterable<Item>;
}

export const freshrss: SourceKind<Freshrss, FreshrssChannel, Api> = {
  use: "freshrss",
  fields: {
    url: required(matching(/^https?:\/\//, "an http or https URL")),
    timeout: optional(whole(1), defaultOf("freshrss", "timeout")),
    max_chars: optional(whole(0), defaultOf("freshrss", "max_chars")),
    unread_only: optional(flag, defaultOf("freshrss", "unread_only")),
  },
  channel: {
    account: required(name),
    skip_feeds: optional(listOf(text), []),
  },
  async *read({ url, timeout, max_chars, unread_only }, { account, skip_feeds }, from, api = new Client(url, timeout)) {
    await api.login(account, readPassword(account));
    for await (const item of api.items(Math.floor(from / 1000), unread_only)) {
      const article = record(item, max_chars);
      yield isSkipped(item, article, skip_feeds) ? { ...article, text: "", status: "skipped" } : { ...article, status: "sent" };
    }
  },
};
