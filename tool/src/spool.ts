// What pull leaves in the spool for the later calls.

import type { Window } from "../../shared/types.ts";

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
