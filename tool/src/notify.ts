// notify: tell a reader such as n8n that data/latest.json may have changed.
//
// An empty POST to one URL, run after index. It needs no mount and no secret,
// only the network the reader is on. A failure is reported; the caller
// decides whether it matters.

import { Failure, log } from "./common.ts";

/** How long the reader has to answer, in milliseconds. */
const TIMEOUT = 5000;

export async function run(url: string): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(TIMEOUT) });
  } catch (e) {
    throw new Failure(`${url}: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Failure(`${url}: HTTP ${response.status}`);
  log("notify", `notified ${url}`);
}
