// The step sift: a quick look at every article, by title and opening, that
// keeps the ones worth reading in full and puts reports of one event together
// (DESIGN 5.6). It says nothing about them: that is for write, which reads
// what is kept.
//
// What it leaves out, no later step sees. So a doubt keeps an article, an
// answer that keeps far too few is a failure, and after a failure everything
// goes on to write.

import path from "node:path";
import { ASSETS, Failure, readJson, readText } from "./common.ts";
import { defaultOf } from "./defaults.ts";
import { fileName, listOf, optional, reference, required, share, whole } from "./fields.ts";
import { jsonLines, named, preferences } from "./prompt.ts";
import type { Spooled } from "./pull.ts";
import type { LeftOut, StepKind } from "./steps.ts";
import type { Articles, Item } from "./work.ts";

interface Ref { ref: number; title: string }
/** What codex answers, as sift-schema.json constrains it. */
export interface Sifted { events: { keep: Ref[]; same: Ref[] }[] }

/** The events in codex's answer. Its form is codex's word only, and an answer
 * that cannot be read must count as a failure of this step, not of the digest. */
function siftedOf(answer: unknown): Sifted {
  const events = (answer as Partial<Sifted> | null)?.events;
  const refs = (list: unknown) => Array.isArray(list)
    && list.every((r: Partial<Ref> | null) => Number.isInteger(r?.ref) && typeof r?.title === "string");
  if (!Array.isArray(events) || !events.every((e: Partial<Sifted["events"][number]> | null) => refs(e?.keep) && refs(e?.same))) {
    throw new Failure("codex's answer does not have the form asked for");
  }
  return { events };
}

export interface Settings {
  model: string;
  /** About how many articles to keep; with no more than that, nothing is asked. */
  keep: number;
  /** How much of each article's text is shown. */
  text_chars: number;
  /** An answer that keeps less than this share of `keep` is a failure. */
  least_kept: number;
  instructions: string[];
}

function promptFor(settings: Settings, channel: { sections: string[]; instructions: string[] }): string {
  const parts = [readText(path.join(ASSETS, "sift.md")), `Keep about ${settings.keep} articles in all.`];
  if (channel.sections.length) {
    parts.push("The digest has the sections below. Keep candidates for every one of them, above all "
      + `for those that few articles fit:\n\n${channel.sections.map((s) => `- ${s}`).join("\n")}`);
  }
  return [...parts, ...preferences([...channel.instructions, ...settings.instructions])].join("\n\n") + "\n";
}

/** The articles an answer keeps, with how many feeds report the event of each,
 * and what became of the others. */
export function apply({ events }: Sifted, input: Articles): { items: Item[]; left_out: LeftOut[] } {
  const articles = input.items.map((i) => i.article);
  const kept = new Map<string, number>();
  const same = new Map<string, string>();
  for (const event of events) {
    // A number and a title that disagree keep both: one too many does no harm.
    // The title comes first, being the one a repeat is recorded against.
    const keep = event.keep.flatMap(({ ref, title }) => [...new Set([named(ref, title, articles), articles[ref]])].filter((a) => !!a)) as Spooled[];
    const repeats = event.same.flatMap(({ ref, title }) => named(ref, title, articles) ?? []);
    if (!keep.length) continue;
    const feeds = new Set([...keep, ...repeats].map((a) => a.feed)).size;
    for (const a of keep) kept.set(a.article, Math.max(feeds, kept.get(a.article) ?? 0));
    for (const a of repeats) if (!same.has(a.article)) same.set(a.article, keep[0]!.article);
  }
  return {
    items: input.items.flatMap((i) => {
      const feeds = kept.get(i.article.article);
      return feeds === undefined ? [] : [{ ...i, feeds: Math.max(feeds, i.feeds) }];
    }),
    left_out: articles.filter((a) => !kept.has(a.article)).map(({ article }) => {
      const as = same.get(article);
      return as === undefined ? { article } : { article, same_as: as };
    }),
  };
}

export const sift: StepKind<Settings, Articles, Articles> = {
  use: "sift",
  takes: "articles",
  gives: "articles",
  optional: true,
  fields: {
    model: required(reference("models")),
    keep: optional(whole(1), defaultOf("sift", "keep")),
    text_chars: optional(whole(0), defaultOf("sift", "text_chars")),
    least_kept: optional(share, defaultOf("sift", "least_kept")),
    instructions: optional(listOf(fileName), []),
  },
  prepare: (settings, { channel }) => { promptFor(settings, channel); },
  async run(settings, input, { config, channel, ask, log }) {
    if (input.items.length <= settings.keep) return { value: input };
    const lines = jsonLines(input.items.map(({ article: a }, n) => ({
      n, feed: a.feed, title: a.title, length: a.text.length, text: a.text.slice(0, settings.text_chars),
    })));
    const answer = siftedOf(await ask(config.models[settings.model]!, promptFor(settings, channel), lines, readJson(path.join(ASSETS, "sift-schema.json"))));
    const { items, left_out } = apply(answer, input);
    if (items.length < settings.keep * settings.least_kept) throw new Failure(`codex kept only ${items.length} of ${input.items.length} articles, not about ${settings.keep}`);
    log.info("articles sifted", { articles: input.items.length, kept: items.length, repeats: left_out.filter((l) => l.same_as).length });
    return { value: { ...input, items }, left_out };
  },
};
