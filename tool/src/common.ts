// Paths and small helpers shared by every command.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The directory holding rules.md, schema.json and known_hosts: tool/assets
 * from the source tree; the image sets AI_DIGEST_ASSETS for the compiled one. */
export const ASSETS = process.env.AI_DIGEST_ASSETS
  ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets");

// Where each mount appears in the container. Every one can be moved with an
// environment variable, for running outside the image. Read on each call so
// tests can point them elsewhere.
export const dirs = {
  get config() { return process.env.AI_DIGEST_CONFIG ?? "/config"; },
  get spool() { return process.env.AI_DIGEST_SPOOL ?? "/spool"; },
  get data() { return process.env.AI_DIGEST_DATA ?? "/data"; },
  get web() { return process.env.AI_DIGEST_WEB ?? "/web"; },
  get secrets() { return process.env.AI_DIGEST_SECRETS ?? "/secrets"; },
  get appWeb() { return process.env.AI_DIGEST_APP_WEB ?? "/app/web"; },
};

export const VERSION = process.env.AI_DIGEST_VERSION ?? "dev";
export const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

/** An error to report in one line and exit on, without a stack trace. */
export class Failure extends Error {}

export function log(command: string, message: string): void {
  process.stderr.write(`ai-digest ${command}: ${message}\n`);
}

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

/** `24h`, `7d`, `90m` or `30s` as milliseconds. */
export function duration(value: string): number {
  const m = /^(\d+)([smhd])$/.exec(value);
  if (!m) throw new Failure(`not a duration: ${JSON.stringify(value)} (use e.g. 24h, 7d, 90m)`);
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "s" | "m" | "h" | "d"];
  return Number(m[1]) * unit * 1000;
}

// ---- time ------------------------------------------------------------------

/** A moment seen in a time zone: its local date and ISO time with offset. */
export interface Moment { ms: number; date: string; iso: string }

export function zoned(ms: number, timezone: string): Moment {
  ms = Math.floor(ms / 1000) * 1000;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(ms).map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const offset = Math.round((Date.parse(`${date}T${time}Z`) - ms) / 60000);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return { ms, date, iso: `${date}T${time}${sign}${hh}:${mm}` };
}

// ---- files -------------------------------------------------------------------

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Failure(`${file}: ${(e as Error).message}`);
  }
}

export function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/** Write beside the final name and rename into place, so a reader never sees half a file. */
export function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function writeJson(file: string, value: unknown, indent: number | undefined = 2): void {
  writeAtomic(file, JSON.stringify(value, null, indent) + "\n");
}

export function writeJsonl(file: string, rows: unknown[]): void {
  writeAtomic(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
}

export function readJsonl<T>(file: string): T[] {
  return fs.readFileSync(file, "utf8").split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as T];
    } catch (e) {
      throw new Failure(`${file} line ${i + 1}: ${(e as Error).message}`);
    }
  });
}

export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// ---- article IDs (DESIGN 5.5) ------------------------------------------------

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
