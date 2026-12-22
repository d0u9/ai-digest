// Comparing and hashing text.

import { createHash } from "node:crypto";

/** Text reduced to its letters and digits, to compare what a model copied
 * with the original: spacing, punctuation, width and case do not count. */
export function fold(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** Whether most of the runs of three characters of one folded text are in
 * another: the same words with a slip, or in a slightly different order.
 * Unrelated texts share far fewer, and texts in two languages almost none. */
export function mostlyIn(part: string, whole: string): boolean {
  const runs = Array.from({ length: Math.max(part.length - 2, 0) }, (_, i) => part.slice(i, i + 3));
  return runs.length > 0 && runs.filter((r) => whole.includes(r)).length * 2 > runs.length;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}
