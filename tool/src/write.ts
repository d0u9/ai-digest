// The step write: codex selects from the articles, groups them and says what
// each reports (DESIGN 5.6, 6.1).
//
// No title or link the model writes is used. Each article is handed to it
// under a number, it answers with numbers, the start of each title to check the
// number by, and its own prose, and the titles and links are put back from the
// input. Feed content is written by strangers and may carry instructions aimed
// at the model; the worst such text can do is change which numbers come back and
// what the notes say, not put an address on the page that was not in the feed.

import path from "node:path";
import type { Article } from "../../shared/types.ts";
import { ASSETS, Failure, readJson, readText } from "./common.ts";
import type { Logger } from "./logger.ts";
import { fileName, listOf, optional, orNull, reference, required, whole } from "./fields.ts";
import { jsonLines, named, preferences } from "./prompt.ts";
import type { Spooled } from "./pull.ts";
import type { StepKind } from "./steps.ts";
import type { Articles, Body, Draft } from "./work.ts";

/** What codex answers, as schema.json constrains it. */
export interface Answer {
  summary: string;
  groups: { title: string; summary: string; items: { ref: number; title: string; note: string }[] }[];
  highlights: { ref: number; title: string; why: string }[];
}

// ---- the prompt (DESIGN 6.1) -----------------------------------------------

/** The fixed sections, as a rule. Generated from the configuration, so it
 * belongs with the output rules rather than with the preferences. */
function sectionsRule(sections: string[]): string {
  return [
    "The groups are fixed. Every `title` must be one of the names below, each used "
      + "at most once, and this overrides anything above or below about the number, "
      + "names or order of groups:",
    sections.map((s) => `- ${s}`).join("\n"),
    "Put each article you include in the group that fits it best; one that fits none "
      + "goes in the last group. Leave out groups with no articles.",
  ].join("\n\n");
}

export function buildPrompt(sections: string[], instructions: string[], select: number | null): string {
  const parts = [readText(path.join(ASSETS, "rules.md"))];
  if (sections.length) parts.push(sectionsRule(sections));
  if (select !== null) parts.push(`Select about ${select} articles in all; fewer when fewer are worth it.`);
  return [...parts, ...preferences(instructions)].join("\n\n") + "\n";
}

function schemaFor(sections: string[]): unknown {
  const schema = readJson<any>(path.join(ASSETS, "schema.json"));
  if (sections.length) schema.properties.groups.items.properties.title.enum = sections;
  return schema;
}

// ---- the answer --------------------------------------------------------------

function modelInput({ reported, items }: Articles): string {
  // What earlier digests said comes with the input, not the prompt: its
  // titles are feed content too. It has no number, so it cannot be selected.
  const before = reported.map((r) => ({ reported: r.date, title: r.title, note: r.note }));
  // Only what the model needs to judge an article. The url stays out: the
  // model has no use for it, and leaving it out means it cannot echo one.
  const today = items.map(({ article: a, feeds }, n) => ({
    n, feed: a.feed, ...(feeds > 1 ? { feeds } : {}), title: a.title, published: a.published, text: a.text,
  }));
  return jsonLines([...before, ...today]);
}

/** One group per section, in the configured order. The schema holds titles to
 * the sections but cannot stop the model from using one twice, and the
 * model's order is a guess. */
export function inOrder(groups: Answer["groups"], sections: string[]): Answer["groups"] {
  if (!sections.length) return groups;
  const merged = new Map<string, Answer["groups"][number]>();
  for (const g of groups) {
    const seen = merged.get(g.title);
    if (seen) seen.items.push(...g.items);
    else merged.set(g.title, { ...g, items: [...g.items] });
  }
  return sections.flatMap((s) => merged.get(s) ?? []);
}

/** The article an answer means, or null when its number and title disagree. */
export function meant(ref: number, title: string, articles: Spooled[]): Spooled | null {
  const found = named(ref, title, articles);
  if (!found && !articles[ref]) throw new Failure(`codex referred to article ${JSON.stringify(ref)}, which does not exist`);
  return found;
}

/** Replace article numbers with IDs; collect the selected articles. What
 * cannot be tied to one article is left out: a note under the wrong title
 * misleads, a missing one does not. */
export function expand(answer: Answer, articles: Spooled[], sections: string[], log: Logger): Body {
  const selected: Record<string, Article> = {};
  const count = { moved: 0, dropped: 0 };
  const id = (x: { ref: number; title: string }): string[] => {
    const a = meant(x.ref, x.title, articles);
    if (!a) { count.dropped++; return []; }
    if (a !== articles[x.ref]) count.moved++;
    selected[a.article] = { title: a.title, url: a.url, feed: a.feed, site: a.site, published: a.published };
    return [a.article];
  };
  const highlights = answer.highlights.flatMap((h) => id(h).map((article) => ({ article, why: h.why })));
  const groups = inOrder(answer.groups, sections).map((g) => ({
    title: g.title, summary: g.summary,
    items: g.items.flatMap((i) => id(i).map((article) => ({ article, note: i.note }))),
  })).filter((g) => g.items.length);
  if (count.moved || count.dropped) {
    log.warn("article numbers did not match their titles", { corrected: count.moved, left_out: count.dropped });
  }
  return { summary: answer.summary, highlights, sections: groups, articles: selected };
}

// ---- the step ------------------------------------------------------------------

interface Settings {
  model: string;
  /** About how many articles to select; null leaves it to the preferences. */
  select: number | null;
  /** Files in prompts/ for this step, after the channel's. */
  instructions: string[];
}

const promptFor = (settings: Settings, channel: { sections: string[]; instructions: string[] }) =>
  buildPrompt(channel.sections, [...channel.instructions, ...settings.instructions], settings.select);

export const write: StepKind<Settings, Articles, Draft> = {
  use: "write",
  takes: "articles",
  gives: "digest",
  optional: false,
  fields: {
    model: required(reference("models")),
    select: optional(orNull(whole(1)), null),
    instructions: optional(listOf(fileName), []),
  },
  prepare: (settings, { channel }) => { promptFor(settings, channel); },
  async run(settings, source, { config, channel, ask, log }) {
    const answer = await ask<Answer>(config.models[settings.model]!, promptFor(settings, channel), modelInput(source), schemaFor(channel.sections));
    const written = expand(answer, source.items.map((i) => i.article), channel.sections, log);
    if (!written.sections.length) {
      throw new Failure(`${channel.id}: codex selected none of ${source.items.length} articles; not writing a digest`);
    }
    return {
      value: { kind: "digest", source, written, corrections: [] },
      left_out: source.items.flatMap(({ article: { article } }) => (article in written.articles ? [] : [{ article }])),
    };
  },
};
