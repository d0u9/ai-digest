#!/usr/bin/env node
// ai-digest: pull, digest, archive and index a daily RSS digest.
//
// Each subcommand runs in its own one-shot container with only the mounts it
// needs; see DESIGN.md section 8.

import { parseArgs } from "node:util";
import * as archive from "./archive.ts";
import { Failure, VERSION, loadConfig } from "./common.ts";
import * as digest from "./digest.ts";
import * as indexer from "./indexer.ts";
import * as migrate from "./migrate.ts";
import * as notify from "./notify.ts";
import * as publishWeb from "./publish-web.ts";
import * as pull from "./pull.ts";

const USAGE = `usage: ai-digest <command> [options]

  pull --user U       fetch U's articles from FreshRSS into the spool
  digest --user U     have codex digest U's articles; fetch the day's weather
  archive [--no-push | --require-push] commit the spool to the data repository and push
  index [--all]       generate the website's data from the data repository
  notify --url U      POST to U that data/latest.json may have changed
  publish-web         copy the pages into the web root
  migrate             convert the data repository to one tree per kind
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
      user: { type: "string" },
      all: { type: "boolean", default: false },
      url: { type: "string" },
      "no-push": { type: "boolean", default: false },
      "require-push": { type: "boolean", default: false },
    },
    strict: true,
  });
  const need = (name: "user" | "url"): string => {
    const value = values[name];
    if (!value) throw new Failure(`--${name} is required`);
    return value;
  };

  switch (command) {
    case "pull": return pull.run(loadConfig(), need("user"));
    case "digest": return digest.run(loadConfig(), need("user"));
    case "archive":
      if (values["no-push"] && values["require-push"]) {
        throw new Failure("--no-push and --require-push are mutually exclusive");
      }
      return archive.run(loadConfig(), !values["no-push"], values["require-push"]);
    case "index": return indexer.run(loadConfig(), values.all);
    case "notify": return notify.run(need("url"));
    case "publish-web": return publishWeb.run();
    case "migrate": return migrate.run();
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
