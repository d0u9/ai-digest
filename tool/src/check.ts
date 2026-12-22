// The step check: compare what a digest says with the articles it says it about.
//
// A second, separate question to codex, which sees the articles' text and the
// digest's sentences but not how they came about. It lists only what is wrong.
// The model is not trusted here either: it names the words to change, and the
// change is made here, to those words only and only when the evidence holds.
// A check that fails leaves the digest as it was written.

import path from "node:path";
import type { Correction } from "../../shared/types.ts";
import { ASSETS } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readJson } from "./files.ts";
import { fold, mostlyIn } from "./text.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";
import { oneOf, optional, reference, required, share, whole } from "./fields.ts";
import type { Spooled } from "./spool.ts";
import { jsonLines, promptOf } from "./prompt.ts";
import type { StepKind } from "./steps.ts";
import { type Body, type Draft, bodyOf, mapTexts } from "./work.ts";
import type { Reported } from "./store.ts";

/** Something the digest says, and the articles it says it about. */
export interface Statement {
  /** Its place in the digest. */
  at: string;
  text: string;
  articles: string[];
}

/** One place to change, as codex answers it and check-schema.json constrains it. */
export interface Edit {
  i: number;
  kind: "contradicted" | "unsupported";
  /** The words of the statement to take out. */
  claim: string;
  /** The words of the article that say otherwise, or that come closest. */
  quote: string;
  /** What to put in the claim's place; empty when unsupported. */
  replacement: string;
}

export type Ask = (prompt: string, input: string, schema: unknown) => Promise<unknown>;

/** How much an edit may do, and what its evidence needs. */
export interface Limits {
  /** The shortest quotation, in letters and digits, that says something: a
   * lone "5%" is found in almost any article. */
  min_quote: number;
  /** The largest share of a text that may be cut out: more, and what is left
   * says nothing. */
  most_cut: number;
}

/** The edits in codex's answer. Its form is codex's word only, and a check
 * that cannot be read must not cost the digest. */
function editsOf(answer: unknown): Edit[] {
  const edits = (answer as { edits?: unknown } | null)?.edits;
  const valid = (e: Partial<Edit> | null) => Number.isInteger(e?.i) && (e?.kind === "contradicted" || e?.kind === "unsupported")
    && [e.claim, e.quote, e.replacement].every((x) => typeof x === "string");
  if (!Array.isArray(edits) || !edits.every(valid)) throw new Failure("codex's answer does not have the form asked for");
  return edits as Edit[];
}

/** The passages in quotation marks that none of the sources contains. For a
 * translated source that is normal, so the model judges them. */
function strayQuotes(text: string, sources: string[]): string[] {
  return [...text.matchAll(/“([^”]+)”|「([^」]+)」|"([^"]+)"/g)]
    .map((m) => m[1] ?? m[2] ?? m[3]!).filter((quoted) => !sources.some((s) => s.includes(fold(quoted))));
}

const numbers = (text: string): number[] => (text.normalize("NFKC").match(/\d+(?:,\d{3})*(?:\.\d+)?/g) ?? []).map((n) => Number(n.replaceAll(",", "")));

/** The text without a claim, and without the comma the cut leaves before a
 * full stop or at the end. A full stop cut with the claim stays. */
function without(text: string, claim: string): string {
  const rest = text.replace(claim, "").replace(/[，、；：,;:]\s*(?=[。！？.!?]|$)/gu, "").trim();
  const stop = /[。！？.!?]$/u.exec(text.trim())?.[0] ?? "";
  return rest && !/[。！？.!?]$/u.test(rest) ? rest + stop : rest;
}

/** Whether two texts are both written mostly in Latin letters, or neither is.
 * ponytail: the script stands for the language, so German and English count as
 * one; compare detected languages if a digest translates within a script. */
function sameScript(a: string, b: string): boolean {
  const latin = (text: string) => (text.match(/\p{Script=Latin}/gu)?.length ?? 0) * 2 > (text.match(/\p{L}/gu)?.length ?? 0);
  return latin(a) === latin(b);
}

/** The text with one edit made, or null when its evidence does not hold.
 * Only the claim itself is ever touched, and both kinds need a quotation that
 * is in a source. A contradicted claim is replaced, if the quotation has every
 * number the edit brings in. An unsupported one is taken out, if that can be
 * looked up: the sources lack most of it, in a passage it was not translated
 * from. The model alone too often calls a faithful translation unsupported. */
export function applyEdit(text: string, sources: string[], edit: Edit, limits: Limits): string | null {
  const { kind, claim, quote, replacement } = edit;
  const said = fold(claim), quoted = fold(quote), [before, after, more] = text.split(claim);
  if (said === "" || before === undefined || after === undefined || more !== undefined) return null;
  if (quoted.length < limits.min_quote || !sources.some((s) => s.includes(quoted))) return null;
  if (kind === "unsupported") {
    const found = sources.some((s) => s.includes(said) || mostlyIn(said, s));
    const most = said.length > fold(text).length * limits.most_cut;
    return replacement.trim() || found || most || !sameScript(claim, quote) ? null : without(text, claim);
  }
  const known = [...numbers(claim), ...numbers(quote)];
  // A replacement that is already beside the claim would be said twice.
  if (!replacement.trim() || replacement === claim || before.endsWith(replacement) || after.startsWith(replacement)) return null;
  return numbers(replacement).every((n) => known.includes(n)) ? (before + replacement + after).trim() : null;
}

/** Checks statements in one question; returns what it corrected. */
export async function checkStatements(
  statements: Statement[], articles: Spooled[], reported: Reported[], limits: Limits, prompt: string, ask: Ask, log: Logger,
): Promise<Correction[]> {
  const wanted = new Set(statements.flatMap((s) => s.articles));
  const used = articles.filter((a) => wanted.has(a.article));
  const number = new Map(used.map((a, n) => [a.article, n]));
  const folded = new Map(used.map((a) => [a.article, fold(`${a.title} ${a.feed} ${a.published} ${a.text}`)]));
  const sourcesOf = (s: Statement) => s.articles.map((id) => folded.get(id) ?? "");
  const input = jsonLines([
    ...reported.map((r) => ({ reported: r.date, title: r.title, note: r.note })),
    ...used.map((a, n) => ({ n, title: a.title, feed: a.feed, published: a.published, text: a.text })),
    ...statements.map((s, i) => ({
      i, about: s.articles.map((id) => number.get(id)), statement: s.text, quotes_not_found: strayQuotes(s.text, sourcesOf(s)),
    })),
  ]);
  const edits = editsOf(await ask(prompt, input, readJson(path.join(ASSETS, "check-schema.json"))));

  let refused = edits.filter((e) => !statements[e.i]).length;
  const corrections = statements.flatMap((s, i): Correction[] => {
    let after = s.text;
    const problems: Correction["problems"] = [];
    for (const e of edits.filter((x) => x.i === i)) {
      const edited = applyEdit(after, sourcesOf(s), e, limits);
      if (edited === null) { refused++; continue; }
      after = edited;
      problems.push({ kind: e.kind, claim: e.claim });
    }
    return problems.length ? [{ at: s.at, before: s.text, after, problems }] : [];
  });
  log.info("texts checked", { statements: statements.length, corrected: corrections.length, refused });
  return corrections;
}

/** Which texts each target has, by their place. */
const TARGETS = { notes: /^(why|note)\//, summaries: /^(summary$|section\/)/ };
export type Target = keyof typeof TARGETS;

export function statementsOf(body: Body, target: Target): Statement[] {
  const found: Statement[] = [];
  mapTexts(body, (at, text, articles) => {
    if (TARGETS[target].test(at)) found.push({ at, text, articles });
    return text;
  });
  return found;
}

export const check: StepKind<{ model: string; target: Target } & Limits, Draft, Draft> = {
  use: "check",
  takes: "digest",
  gives: "digest",
  optional: true,
  fields: {
    model: required(reference("models")),
    target: required(oneOf("notes", "summaries")),
    min_quote: optional(whole(1), defaultOf("check", "min_quote")),
    most_cut: optional(share, defaultOf("check", "most_cut")),
  },
  prompt: () => promptOf("check.md", [], []),
  async run({ model, target, ...limits }, draft, { config, prompt, ask, log }) {
    const { items, reported } = draft.source;
    const found = await checkStatements(statementsOf(bodyOf(draft), target), items.map((i) => i.article), reported, limits, prompt,
      (text, input, schema) => ask(config.models[model]!, text, input, schema), log);
    return { value: { ...draft, corrections: [...draft.corrections, ...found] } };
  },
};
