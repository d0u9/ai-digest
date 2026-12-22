// What the environment tells the program: where its files are, and its version.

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
