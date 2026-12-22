// The data repository (DESIGN 5.1): the one place that knows its layout.
//
//     articles/YYYY/MM/DD.jsonl          every article pulled that day, once
//     pulls/YYYY/MM/DD/<user>.jsonl      what became of each in a person's run
//     digests/YYYY/MM/DD/<user>.json     a person's digest, articles by ID
//     weather/YYYY/MM/DD.json            the day's weather
//     markets/YYYY/MM/DD.json            the day's rates and quotes, no history
//     prompts/<sha256>.md                every distinct prompt, once
//
// Each kind of data has its own tree and is written once; the article ID,
// the date, the person, the prompt hash and a quote's symbol join them.
// Everything else reads and writes the repository through this module.

import fs from "node:fs";
import path from "node:path";
import type {
  ArticleRow, Digest, Markets, PullRow, PulledArticle, Series, StoredDigest, StoredMarkets, Weather,
} from "../../shared/types.ts";
import { dirs } from "./environment.ts";
import { readJson, readJsonl, writeJson, writeJsonl } from "./files.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";

const root = (): string => dirs.data;

/** `<kind>/2026/09/27<ext>` for the date `2026-09-27`. */
function dayFile(kind: string, date: string, ext: string): string {
  const [y, m, d] = date.split("-");
  return path.join(root(), kind, y!, m!, d + ext);
}

/** `<kind>/2026/09/27/<user><ext>`. */
function userFile(kind: string, date: string, user: string, ext: string): string {
  return path.join(root(), kind, ...date.split("-"), user + ext);
}

function names(directory: string, pattern: RegExp): string[] {
  try {
    return fs.readdirSync(directory).filter((n) => pattern.test(n)).sort();
  } catch {
    return [];
  }
}

/** Every date a kind has data for, oldest first: a `DD<ext>` file, or with
 * no ext a `DD` directory. */
function dates(kind: string, ext = ""): string[] {
  const found: string[] = [];
  const base = path.join(root(), kind);
  const day = new RegExp(`^\\d{2}${ext.replace(".", "\\.")}$`);
  for (const y of names(base, /^\d{4}$/)) {
    for (const m of names(path.join(base, y), /^\d{2}$/)) {
      for (const d of names(path.join(base, y, m), day)) found.push(`${y}-${m}-${d.slice(0, 2)}`);
    }
  }
  return found;
}

// ---- writing -----------------------------------------------------------------

/**
 * One person's run: the articles it pulled join the day's articles (an
 * article already there keeps its line), its pull statuses replace that
 * person's, and the digest, when there is one, replaces theirs. A digest's
 * own articles are added too, for one with no pull list.
 */
export function putRun(date: string, user: string, digest: Digest | null, pulled: PulledArticle[]): void {
  const file = dayFile("articles", date, ".jsonl");
  const articles = new Map(readRows<ArticleRow>(file).map((a) => [a.article, a]));
  for (const { status: _status, by: _by, same_as: _same, ...row } of pulled) if (!articles.has(row.article)) articles.set(row.article, row);
  for (const [article, a] of Object.entries(digest?.articles ?? {})) {
    if (!articles.has(article)) articles.set(article, { article, ...a, author: "" });
  }
  writeJsonl(file, [...articles.values()].sort((a, b) => a.article.localeCompare(b.article)));
  if (pulled.length) {
    const rows: PullRow[] = pulled.map(({ article, status, by, same_as }) => ({ article, status, by, same_as }));
    writeJsonl(userFile("pulls", date, user, ".jsonl"), rows);
  }
  if (digest) {
    const { articles: _articles, ...stored } = digest;
    writeJson(userFile("digests", date, user, ".json"), stored satisfies StoredDigest);
  }
}

export function putWeather(weather: Weather): void {
  writeJson(dayFile("weather", weather.date, ".json"), weather);
}

/** The day's values only: the history is the days before, read back. */
export function putMarkets(markets: Markets): void {
  const stored: StoredMarkets = {
    ...markets,
    rates: markets.rates.map(({ history: _h, ...r }) => r),
    quotes: markets.quotes.map(({ history: _h, ...q }) => q),
  };
  writeJson(dayFile("markets", markets.date, ".json"), stored);
}

export function promptFile(sha: string): string {
  return path.join(root(), "prompts", `${sha}.md`);
}

// ---- reading -----------------------------------------------------------------

function readRows<T>(file: string): T[] {
  return fs.existsSync(file) ? readJsonl<T>(file) : [];
}

/** Every date with at least one digest, oldest first. */
export function digestDates(): string[] {
  return dates("digests");
}

/** The people with a digest on a date. */
export function digestUsers(date: string): string[] {
  return names(path.join(root(), "digests", ...date.split("-")), /\.json$/).map((n) => n.slice(0, -".json".length));
}

export function readStoredDigest(date: string, user: string): StoredDigest | null {
  return readJson<StoredDigest>(userFile("digests", date, user, ".json"));
}

/** A digest joined with the metadata of the articles it refers to. */
export function readDigest(date: string, user: string): Digest | null {
  const stored = readStoredDigest(date, user);
  if (!stored) return null;
  const wanted = new Set([
    ...stored.highlights.map((h) => h.article),
    ...stored.sections.flatMap((s) => s.items.map((i) => i.article)),
  ]);
  const articles: Digest["articles"] = {};
  for (const { article, author: _author, ...a } of readRows<ArticleRow>(dayFile("articles", date, ".jsonl"))) {
    if (wanted.has(article)) articles[article] = a;
  }
  return { ...stored, articles };
}

/** An article a digest told its reader about, and what it said of it. */
export interface Reported {
  article: string;
  date: string;
  title: string;
  note: string;
}

/** What a person's digests of the `days` days before a date reported, oldest
 * first. The date's own digest is left out: a run that replaces it must be
 * free to report the same articles again. A digest that cannot be read is
 * logged and left out: a possible repeat is better than no news today. */
export function recentlyReported(log: Logger, user: string, date: string, days: number): Reported[] {
  const from = new Date(Date.parse(date) - days * 86400_000).toISOString().slice(0, 10);
  return digestDates().filter((d) => d >= from && d < date).flatMap((d) => {
    let digest: Digest | null = null;
    try {
      digest = readDigest(d, user);
    } catch (e) {
      log.warn("digest not compared with today's articles", { date: d, error: (e as Error).message });
    }
    if (!digest) return [];
    // An article is usually both a highlight and an item; its note wins.
    const notes = new Map([
      ...digest.highlights.map((h) => [h.article, h.why] as const),
      ...digest.sections.flatMap((s) => s.items.map((i) => [i.article, i.note] as const)),
    ]);
    return [...notes].map(([article, note]) => ({ article, date: d, title: digest.articles[article]?.title ?? "", note }));
  });
}

export function readWeather(date: string): Weather | null {
  return readJson<Weather>(dayFile("weather", date, ".json"));
}

export function readStoredMarkets(date: string): StoredMarkets | null {
  return readJson<StoredMarkets>(dayFile("markets", date, ".json"));
}

/** A day's markets with each value's history: its value on each of the
 * days before, up to `stored_days` of them, oldest first, then this one. */
export function readMarkets(date: string): Markets | null {
  const day = readStoredMarkets(date);
  if (!day) return null;
  const before = dates("markets", ".json").filter((d) => d <= date).slice(-defaultOf<number>("markets", "stored_days"))
    .flatMap((d) => (d === date ? [day] : [readStoredMarkets(d)!]));
  const series = (value: (m: StoredMarkets) => number | undefined): Series =>
    before.flatMap((m) => {
      const v = value(m);
      return v === undefined ? [] : [{ date: m.date, value: v }];
    });
  return {
    ...day,
    rates: day.rates.map((r) => ({
      ...r, history: series((m) => m.rates.find((x) => x.base === r.base && x.quote === r.quote)?.value),
    })),
    quotes: day.quotes.map((q) => ({
      ...q, history: series((m) => m.quotes.find((x) => x.symbol === q.symbol)?.value),
    })),
  };
}
