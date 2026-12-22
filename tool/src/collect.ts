// What is saved each day beside the digests (DESIGN 5.3). The day's first
// digest fetches it, for all channels; a later one finds it in the spool or
// the data repository. Each kind is one file and one entry in COLLECTORS.

import path from "node:path";
import { dirs } from "./environment.ts";
import { readJson, writeJson } from "./files.ts";
import type { Moment } from "./time.ts";
import { type Kind, kindOf } from "./fields.ts";
import type { Logger } from "./logger.ts";
import { markets } from "./markets.ts";
import { weather } from "./weather.ts";

export interface Collector<T extends object, D extends { date: string } = { date: string }> extends Kind<T> {
  /** Its file in the spool. */
  file: string;
  /** The day's copy in the data repository. */
  stored(date: string): D | null;
  /** Whether a copy has all the settings ask for: one added since is fetched
   * on the next run, not the next day. */
  complete(settings: T, have: D): boolean;
  /** Null when it cannot be had: it is decoration, and stops no digest. */
  fetch(settings: T, moment: Moment, log: Logger): Promise<D | null>;
}

export const COLLECTORS = [weather, markets] as unknown as readonly Collector<object>[];

export async function collect(log: Logger, wanted: readonly { use: string }[], moment: Moment): Promise<void> {
  await Promise.all(wanted.map(async ({ use, ...settings }) => {
    const kind = kindOf(COLLECTORS, use);
    const file = path.join(dirs.spool, kind.file);
    const spooled = readJson<{ date: string }>(file);
    const have = spooled?.date === moment.date ? spooled : kind.stored(moment.date);
    if (have && kind.complete(settings, have)) return;
    const fetched = await kind.fetch(settings, moment, log);
    if (fetched) writeJson(file, fetched);
  }));
}
