// notify: tell a reader such as n8n that data/latest.json may have changed.
//
// An empty POST to one URL, run after index. It needs no mount and no secret,
// only the network the reader is on. A failure is reported; the caller
// decides whether it matters.

import { Failure, log } from "./common.ts";

/** How long the reader has to answer, in milliseconds. */
const TIMEOUT = 5000;

export async function run(url: string): Promise<void> {
  // A webhook's path or query can hold a token: messages name the origin only.
  // fetch refuses a URL with credentials and quotes it in its error, so such
  // a URL is refused here first.
  const target = URL.canParse(url) ? new URL(url) : null;
  if (!target || !/^https?:$/.test(target.protocol) || target.username || target.password) {
    throw new Failure("--url must be an http or https URL without credentials");
  }
  const { origin } = target;
  let response: Response;
  try {
    response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(TIMEOUT) });
  } catch (e) {
    throw new Failure(`${origin}: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Failure(`${origin}: HTTP ${response.status}`);
  log("notify", `notified ${origin}`);
}
