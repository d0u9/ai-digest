// What the steps of a pipeline pass on: articles, or a digest. A value is never
// changed; a step returns a new one, so two steps may work from the same.

import type { Correction, Digest } from "../../shared/types.ts";
import type { Spooled } from "./spool.ts";
import type { Reported } from "./store.ts";

export type Body = Pick<Digest, "summary" | "highlights" | "sections" | "articles">;

export interface Item {
  article: Spooled;
  /** How many feeds report the same event. */
  feeds: number;
}

export interface Articles {
  kind: "articles";
  items: Item[];
  /** What recent digests told the reader. */
  reported: Reported[];
}

export interface Draft {
  kind: "digest";
  /** What it was written from. */
  source: Articles;
  /** As it was written. Later steps add corrections and leave this alone, so
   * that what two of them found can be put together. */
  written: Body;
  corrections: Correction[];
}

export type Value = Articles | Draft;

/** Each text of a digest once, with its place and the articles it is about,
 * put back as `change` returns it. */
export function mapTexts(body: Body, change: (at: string, text: string, articles: string[]) => string): Body {
  const all = Object.keys(body.articles);
  return {
    summary: change("summary", body.summary, all),
    highlights: body.highlights.map((h, n) => ({ ...h, why: change(`why/${n}`, h.why, [h.article]) })),
    sections: body.sections.map((s, n) => ({
      ...s,
      // It may mention an article listed in another section.
      summary: change(`section/${n}`, s.summary, all),
      items: s.items.map((i, m) => ({ ...i, note: change(`note/${n}/${m}`, i.note, [i.article]) })),
    })),
    articles: body.articles,
  };
}

/** The digest's texts with its corrections made. */
export function bodyOf(draft: Draft): Body {
  const last = new Map(draft.corrections.map((c) => [c.at, c.after]));
  return mapTexts(draft.written, (at, text) => last.get(at) ?? text);
}

/** Several drafts of one digest as one, with the corrections of all. When two
 * changed the same text, the first draft's stands. */
function combineDrafts(drafts: Draft[]): Draft {
  const current = new Map<string, string>();
  mapTexts(drafts[0]!.written, (at, text) => { current.set(at, text); return text; });
  const corrections = [...new Set(drafts.flatMap((d) => d.corrections))].filter((c) => {
    if (current.get(c.at) !== c.before) return false;
    current.set(c.at, c.after);
    return true;
  });
  return { ...drafts[0]!, corrections };
}

function combineArticles(lists: Articles[], order: Map<string, number>): Articles {
  const items = new Map<string, Item>();
  for (const item of lists.flatMap((l) => l.items)) {
    const seen = items.get(item.article.article);
    items.set(item.article.article, seen && seen.feeds >= item.feeds ? seen : item);
  }
  const reported = new Map(lists.flatMap((l) => l.reported).map((r) => [`${r.date} ${r.article}`, r]));
  const at = (item: Item) => order.get(item.article.article) ?? 0;
  return { kind: "articles", items: [...items.values()].sort((a, b) => at(a) - at(b)), reported: [...reported.values()] };
}

/** What every kind of value can do; the graph asks no more of one. */
interface ValueKind<V extends Value> {
  /** How many articles it has: those left, or those a digest selected. */
  size(value: V): number;
  /** Several as one. `order` is where each article was pulled. */
  combine(values: V[], order: Map<string, number>): V;
}

const VALUES: { [K in Value["kind"]]: ValueKind<Extract<Value, { kind: K }>> } = {
  articles: { size: ({ items }) => items.length, combine: combineArticles },
  digest: { size: ({ written }) => Object.keys(written.articles).length, combine: combineDrafts },
};
const kindOfValue = (value: Value) => VALUES[value.kind] as ValueKind<Value>;

export const size = (value: Value): number => kindOfValue(value).size(value);

/** What a step gets that takes from several, all of one kind. */
export function combine<V extends Value>(values: V[], order: Map<string, number>): V {
  return values.length === 1 ? values[0]! : kindOfValue(values[0]!).combine(values, order) as V;
}
