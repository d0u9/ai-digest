// notify: tell a reader such as n8n that data/index.json may have changed.
//
// An empty POST to one URL, run after index. It needs no mount and no secret,
// only the network the reader is on. A failure is reported; the caller
// decides whether it matters.

import { Failure } from "./failure.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";

export async function run(log: Logger, url: string): Promise<void> {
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
    response = await fetch(url, { method: "POST", signal: AbortSignal.timeout(defaultOf("notify", "timeout_ms")) });
  } catch (e) {
    throw new Failure(`${origin}: ${(e as Error).message}`);
  }
  if (!response.ok) throw new Failure(`${origin}: HTTP ${response.status}`);
  log.info("reader notified", { origin });
}
