#!/usr/bin/env node
// ai-digest: pull, digest, archive and index a daily RSS digest.
//
// Each subcommand runs in its own one-shot container with only the mounts it
// needs; see DESIGN.md section 8.

import { parseArgs } from "node:util";
import * as archive from "./archive.ts";
import { VERSION } from "./environment.ts";
import { Failure } from "./failure.ts";
import { type Config, checkedConfig, loadConfig } from "./config.ts";
import * as digest from "./digest.ts";
import { object } from "./fields.ts";
import * as indexer from "./indexer.ts";
import type { Logger } from "./logger.ts";
import * as notify from "./notify.ts";
import * as publishWeb from "./publish-web.ts";
import * as pull from "./pull.ts";
import { type LogSettings, logSettings, stderrLogger } from "./stderr-log.ts";

const USAGE = `usage: ai-digest <command> [options]

  channels            list the channels, one id a line, for a script to call pull and digest
  config              check the configuration and the prompts; print it with its defaults
  pull --channel C    fetch C's articles from its source into the spool
  digest --channel C  run C's pipeline on them; collect the day's other data
  archive [--no-push | --require-push] commit the spool to the data repository and push
  index               publish the data repository's digests as the news data contract says
  notify --url U      POST to U that data/index.json may have changed
  publish-web         copy the pages into the web root
  --version`;

export async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === "--version") {
    console.log(VERSION);
    return;
  }
  const { values } = parseArgs({
    args: rest,
    options: {
      channel: { type: "string" },
      url: { type: "string" },
      "no-push": { type: "boolean", default: false },
      "require-push": { type: "boolean", default: false },
    },
    strict: true,
  });
  const need = (name: "channel" | "url"): string => {
    const value = values[name];
    if (!value) throw new Failure(`--${name} is required`);
    return value;
  };

  // The one place that chooses where logs go.
  const logger = (settings: LogSettings) => stderrLogger(settings, { command });
  const configured = <T>(run: (log: Logger, config: Config) => T): T => {
    const config = loadConfig();
    return run(logger(config.log), config);
  };

  switch (command) {
    case "channels":
      for (const { id } of loadConfig().channels) console.log(id);
      return;
    case "config":
      console.log(JSON.stringify(checkedConfig(), null, 2));
      return;
    case "pull": return configured((log, config) => pull.run(log.with({ channel: need("channel") }), config, need("channel")));
    case "digest": return configured((log, config) => digest.run(log.with({ channel: need("channel") }), config, need("channel")));
    case "archive":
      if (values["no-push"] && values["require-push"]) {
        throw new Failure("--no-push and --require-push are mutually exclusive");
      }
      return configured((log, config) => archive.run(log, config, !values["no-push"], values["require-push"]));
    case "index": return configured(indexer.run);
    // These two have no configuration mounted.
    case "notify": return notify.run(logger(object(logSettings)("log", {}, {})), need("url"));
    case "publish-web": return publishWeb.run(logger(object(logSettings)("log", {}, {})));
    default:
      throw new Failure(`unknown command ${JSON.stringify(command ?? "")}\n${USAGE}`);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((e: unknown) => {
    if (!(e instanceof Failure) && !(e instanceof TypeError && "code" in e)) throw e;
    process.stderr.write(`ai-digest ${process.argv[2] ?? ""}: ${e.message}\n`);
    process.exitCode = 1;
  });
}
