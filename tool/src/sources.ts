// Where a channel's articles come from. Each kind says what the source itself
// needs and what a channel says of it; pull reads them.

import { NAME, duration } from "./common.ts";
import { type Fields, type Kind, type Reader, flag, listOf, matching, optional, required, text, whole } from "./fields.ts";

export interface SourceKind<S extends object, C extends object> extends Kind<S> { channel: Fields<C> }

const span: Reader<string> = (where, value, known) => {
  const given = text(where, value, known);
  duration(given);
  return given;
};

/** A FreshRSS instance, over its Google Reader API. */
export interface Freshrss {
  url: string;
  /** Seconds for one request. */
  timeout: number;
  /** How far back to read the first time, and at most after an outage. */
  since: string;
  max_window: string;
  /** How much of an article's text is kept. */
  max_chars: number;
  unread_only: boolean;
}

export interface FreshrssChannel {
  /** Whose articles; also the name of the file with the password. */
  account: string;
  /** Feeds by title, or sites by domain, whose articles are left out. */
  skip_feeds: string[];
}

export const freshrss: SourceKind<Freshrss, FreshrssChannel> = {
  use: "freshrss",
  fields: {
    url: required(matching(/^https?:\/\//, "an http or https URL")),
    timeout: optional(whole(1), 30),
    since: optional(span, "24h"),
    max_window: optional(span, "7d"),
    max_chars: optional(whole(0), 4000),
    unread_only: optional(flag, false),
  },
  channel: {
    account: required(matching(NAME, `a name like ${NAME.source}`)),
    skip_feeds: optional(listOf(text), []),
  },
};

export const SOURCES = [freshrss] as unknown as readonly SourceKind<object, object>[];
