// Where a channel's articles come from. Each kind is one file and one entry in
// SOURCES; pull reads whichever a channel names and knows none of them.

import { duration } from "./common.ts";
import { defaultOf } from "./defaults.ts";
import { type Fields, type Kind, type Reader, optional, text } from "./fields.ts";
import { freshrss } from "./freshrss.ts";
import type { Spooled } from "./pull.ts";

/** What every source has: how far back to read the first time, and at most
 * after an outage. */
export interface Source { use: string; since: string; max_window: string }

const span: Reader<string> = (where, value, known) => {
  const given = text(where, value, known);
  duration(given);
  return given;
};
export const sourceFields: Fields<Omit<Source, "use">> = {
  since: optional(span, defaultOf("source", "since")),
  max_window: optional(span, defaultOf("source", "max_window")),
};

export interface SourceKind<S extends object, C extends object, A extends object> extends Kind<S> {
  /** What a channel says of the source. */
  channel: Fields<C>;
  /** Every article that arrived after `from`, in milliseconds. One the channel
   * does not want is `skipped` and without text. `api` stands in for the
   * outside world in tests. */
  read(settings: S, channel: C, from: number, api?: A): AsyncIterable<Spooled>;
}

export const SOURCES = [freshrss] as unknown as readonly SourceKind<object, object, object>[];
