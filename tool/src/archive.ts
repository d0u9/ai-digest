// archive: move the spool into the data repository, commit and push.
//
// One commit per run. A failed push is reported but is not an error: the
// commit stays in the clone and the next run pushes it with its own.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Digest, Markets, PulledArticle, Weather } from "../../shared/types.ts";
import { ASSETS, type Config, Failure, dirs, log, now, readJson, readJsonl } from "./common.ts";
import { promptFile, putMarkets, putRun, putWeather, readStoredDigest } from "./store.ts";

const AUTHOR = ["-c", "user.name=ai-digest", "-c", "user.email=ai-digest@localhost"];

export function git(args: string[], options: { check?: boolean; env?: NodeJS.ProcessEnv } = {}) {
  const result = spawnSync("git", ["-C", dirs.data, ...AUTHOR, ...args], {
    encoding: "utf8", env: options.env ?? process.env,
  });
  if (result.error) throw new Failure(`git: ${result.error.message}`);
  if ((options.check ?? true) && result.status !== 0) {
    throw new Failure(`git ${args[0]}: ${(result.stderr || result.stdout).trim()}`);
  }
  return result;
}

/** Push with the deploy key and GitHub's published host key only: no agent,
 * no user configuration, no trust on first use. */
function sshEnv(): NodeJS.ProcessEnv {
  const key = path.join(dirs.secrets, "deploy_key");
  if (!fs.existsSync(key)) throw new Failure(`${key} not found; mount the data repository's deploy key there`);
  const known = path.join(ASSETS, "known_hosts");
  return {
    ...process.env,
    GIT_SSH_COMMAND: `ssh -F /dev/null -i ${key} -o IdentitiesOnly=yes -o IdentityAgent=none`
      + ` -o UserKnownHostsFile=${known} -o StrictHostKeyChecking=yes`,
  };
}

/**
 * Stores every spool file this run produced in the data repository (through
 * store.ts) and returns them, to be deleted once committed.
 */
function storeSpool(config: Config, today: string): string[] {
  const done: string[] = [];
  const weather = path.join(dirs.spool, "weather.json");
  const w = readJson<Weather>(weather);
  if (w?.date === today) { putWeather(w); done.push(weather); }
  const markets = path.join(dirs.spool, "markets.json");
  const m = readJson<Markets>(markets);
  if (m?.date === today) { putMarkets(m); done.push(markets); }
  for (const user of Object.keys(config.users)) {
    const digestFile = path.join(dirs.spool, `${user}.json`);
    const pulledFile = path.join(dirs.spool, `${user}.pulled.jsonl`);
    const digest = readJson<Digest>(digestFile);
    const pulled = fs.existsSync(pulledFile) ? readJsonl<PulledArticle>(pulledFile) : [];
    if (!digest && !pulled.length) continue;
    putRun(today, user, digest, pulled);
    done.push(...[digestFile, pulledFile].filter((f) => fs.existsSync(f)));
  }
  const prompts = path.join(dirs.spool, "prompts");
  for (const name of fs.existsSync(prompts) ? fs.readdirSync(prompts).sort() : []) {
    const source = path.join(prompts, name);
    const target = promptFile(path.basename(name, ".md"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    done.push(source);
  }
  return done;
}

function message(config: Config, today: string): string {
  const counts = Object.keys(config.users).flatMap((user) => {
    const digest = readStoredDigest(today, user);
    return digest?.date === today ? [`${user} ${digest.stats.selected}`] : [];
  });
  return `${today}: ${counts.join(", ") || "no digests"}`;
}

/** With push false, commit only: the commit stays in the clone, for a test
 * host that must not write to the data repository. */
export function run(config: Config, push = true): void {
  if (!fs.existsSync(path.join(dirs.data, ".git"))) {
    throw new Failure(`${dirs.data} is not a clone of the data repository`);
  }
  const today = now(config).date;
  const env = push ? sshEnv() : undefined;

  const stored = storeSpool(config, today);
  git(["add", "--all", "--", "."]);
  if (git(["diff", "--cached", "--quiet"], { check: false }).status === 0) {
    log("archive", "nothing new to commit");
  } else {
    git(["commit", "--quiet", "-m", message(config, today)]);
    log("archive", `committed ${stored.length} files for ${today}`);
  }
  // Only now, once they are committed, do the spool files go.
  for (const source of stored) fs.rmSync(source);

  if (!env) {
    log("archive", "push skipped (--no-push); the commit stays local");
    return;
  }
  const pushed = git(["push", "--quiet", "origin", `HEAD:${config.data.branch}`], { check: false, env });
  if (pushed.status !== 0) log("archive", `push failed; the commit stays local: ${pushed.stderr.trim()}`);
}
