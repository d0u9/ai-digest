// pull: fetch a channel's articles from its source into the spool.
//
// Writes two files:
//
//     spool/<channel>.articles.jsonl   one line per article, body as plain text
//     spool/<channel>.window.json      the pull window and the counts
//
// Articles the channel skips are kept, marked "skipped" and with no text, so
// the data repository records that they arrived. Everything else is "sent":
// digest hands it to the pipeline.

import path from "node:path";
import type { Window } from "../../shared/types.ts";
import { dirs, duration, writeJson, writeJsonl, zoned, now } from "./common.ts";
import { type Config, channelOrFail, sourceKey } from "./config.ts";
import { kindOf } from "./fields.ts";
import type { Logger } from "./logger.ts";
import { SOURCES } from "./sources.ts";
import { digestDates, readStoredDigest } from "./store.ts";

/** An article as pull hands it to digest: metadata plus the body as text. */
export interface Spooled {
  article: string;
  title: string;
  url: string;
  feed: string;
  site: string;
  published: string;
  author: string;
  text: string;
  status: "sent" | "skipped";
}

export interface SpooledWindow extends Window {
  pulled: number;
  skipped: number;
  /** What the configuration said of the source, for digest, a later call, to compare. */
  source: string;
}

/**
 * The pull window for this run (DESIGN 8.2), in epoch milliseconds. Starts
 * where the person's previous digest ended, or where today's started when
 * today already has one; with no previous digest, `since` before now. Never
 * further back than `max_window`.
 */
export function pullWindow(log: Logger, config: Config, id: string, nowMs: number, today: string): number {
  const { since, max_window } = config.sources[channelOrFail(config, id).source.name]!;
  let start: number | null = null;
  for (const day of digestDates().reverse()) {
    const span = readStoredDigest(day, id)?.run?.window;
    if (!span?.to) continue;
    start = Date.parse(day === today ? span.from : span.to);
    break;
  }
  start ??= nowMs - duration(since);
  const cap = nowMs - duration(max_window);
  if (start < cap) {
    const iso = (ms: number) => zoned(ms, config.timezone).iso;
    log.warn("articles beyond max_window are not read", { from: iso(start), to: iso(cap), max_window });
  }
  return Math.max(start, cap);
}

/** `api` is for tests: it stands in for what the source would ask. */
export async function run(log: Logger, config: Config, id: string, api?: object): Promise<void> {
  const channel = channelOrFail(config, id);
  const settings = config.sources[channel.source.name]!;
  const moment = now(config.timezone);
  const start = pullWindow(log, config, id, moment.ms, moment.date);
  const from = zoned(start, config.timezone).iso;
  // The same link from two feeds is one article.
  const rows = new Map<string, Spooled>();
  for await (const article of kindOf(SOURCES, settings.use).read(settings, channel.source, start, api)) {
    if (!rows.has(article.article)) rows.set(article.article, article);
  }
  const all = [...rows.values()], skipped = all.filter((a) => a.status === "skipped").length;
  writeJsonl(path.join(dirs.spool, `${id}.articles.jsonl`), all);
  const span: SpooledWindow = { from, to: moment.iso, pulled: all.length, skipped, source: sourceKey(config, channel) };
  writeJson(path.join(dirs.spool, `${id}.window.json`), span);
  log.info("articles pulled", { articles: all.length, skipped, from });
}
