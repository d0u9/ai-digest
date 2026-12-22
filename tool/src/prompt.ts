// What questions to codex share: the reader's preferences, and how an answer
// refers to an article.

import path from "node:path";
import { Failure, dirs, fold, mostlyIn, readText } from "./common.ts";
import type { Spooled } from "./pull.ts";

/** A file in prompts/. Every one named must be there: a digest made without
 * what its reader cares about is not worth its model call. */
function instruction(name: string): string {
  const file = path.join(dirs.config, "prompts", name);
  const text = readText(file);
  if (!text) throw new Failure(`${file} is missing or empty; not calling codex without it`);
  return text;
}

/** The files as the last parts of a prompt; a later one wins. */
export function preferences(files: string[]): string[] {
  const [first, ...more] = files.map(instruction);
  return [
    ...(first === undefined ? [] : ["## Preferences\n\n" + first]),
    ...more.map((own) => "## This reader's own preferences\n\n"
      + "Where these disagree with the preferences above, these win.\n\n" + own),
  ];
}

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
