// What questions to codex share: the reader's preferences, and how an answer
// refers to an article.

import path from "node:path";
import { ASSETS, dirs } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readJson, readText } from "./files.ts";
import { fold, mostlyIn } from "./text.ts";
import type { Spooled } from "./spool.ts";

/** A file in prompts/. Every one named must be there: a digest made without
 * what its reader cares about is not worth its model call. */
function instruction(name: string): string {
  const file = path.join(dirs.config, "prompts", name);
  const text = readText(file);
  if (!text) throw new Failure(`${file} is missing or empty; not calling codex without it`);
  return text;
}

/** One of the short texts in assets/phrases.json, with its {places} filled in. */
export function phrase(name: string, values: Record<string, string | number>): string {
  const text = readJson<Record<string, string>>(path.join(ASSETS, "phrases.json"))?.[name];
  if (text === undefined) throw new Failure(`${ASSETS}/phrases.json has no ${name}`);
  return text.replace(/\{(\w+)\}/g, (_, place: string) => String(values[place]));
}

/** A prompt: a file of rules from assets/, more rules, then the files of the
 * reader's preferences, of which a later one wins. */
export function promptOf(rules: string, more: string[], instructions: string[]): string {
  const [first, ...own] = instructions.map(instruction);
  return [
    readText(path.join(ASSETS, rules)),
    ...more,
    ...(first === undefined ? [] : [phrase("preferences", { text: first })]),
    ...own.map((text) => phrase("own-preferences", { text })),
  ].join("\n\n") + "\n";
}

/** Names as the lines of a list. */
export const listed = (names: string[]): string => names.map((name) => `- ${name}`).join("\n");

/** How an answer refers to an article: its number, and the start of its title
 * to check the number by. */
export interface Ref { ref: number; title: string }

export const jsonLines = (lines: object[]): string => lines.map((line) => JSON.stringify(line) + "\n").join("");

/** The article an answer means. The model at times gives one article's number
 * to what it says of another; the start of the title it copied tells. When
 * the two disagree the title wins, if it is one article's only. When it is
 * no article's, it may be the numbered one's copied with a slip; otherwise null. */
export function named({ ref, title }: Ref, articles: Spooled[]): Spooled | null {
  const copied = fold(title);
  const fits = (a: Spooled) => (copied ? fold(a.title).startsWith(copied) : a.title.trim() === title.trim());
  const numbered = articles[ref];
  if (numbered && fits(numbered)) return numbered;
  const others = articles.filter(fits);
  if (others.length === 1) return others[0]!;
  return numbered && !others.length && mostlyIn(copied, fold(numbered.title)) ? numbered : null;
}
