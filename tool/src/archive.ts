// archive: move the spool into the data repository, commit and push.
//
// One commit per run. A failed push is reported but is not an error: the
// commit stays in the clone and the next run pushes it with its own.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Digest, Markets, PulledArticle, Weather } from "../../shared/types.ts";
import { ASSETS, dirs } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readJson, readJsonl } from "./files.ts";
import { now } from "./time.ts";
import { defaultOf } from "./defaults.ts";
import { type Fields, optional, text } from "./fields.ts";
import type { Logger } from "./logger.ts";
import type { Config } from "./config.ts";
import type { SpooledWindow } from "./spool.ts";
import { promptFile, putMarkets, putRun, putWeather, readStoredDigest } from "./store.ts";

export interface ArchiveSettings {
  /** The data repository's branch. */
  branch: string;
}
export const archiveFields: Fields<ArchiveSettings> = { branch: optional(text, defaultOf("archive", "branch")) };

const AUTHOR = ["-c", "user.name=ai-digest", "-c", "user.email=ai-digest@localhost"];

function git(args: string[], options: { check?: boolean; env?: NodeJS.ProcessEnv } = {}) {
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
 * store.ts). Returns them, to be deleted once committed, and the dates of
 * the digests among them. A run an earlier archive did not get to keeps its
 * own date, not today's.
 */
function storeSpool(config: Config, today: string): { done: string[]; dates: string[] } {
  const done: string[] = [];
  const dates = new Set<string>();
  const weather = path.join(dirs.spool, "weather.json");
  const w = readJson<Weather>(weather);
  if (w?.date === today) { putWeather(w); done.push(weather); }
  const markets = path.join(dirs.spool, "markets.json");
  const m = readJson<Markets>(markets);
  if (m?.date === today) { putMarkets(m); done.push(markets); }
  for (const { id: user } of config.channels) {
    const digestFile = path.join(dirs.spool, `${user}.json`);
    const pulledFile = path.join(dirs.spool, `${user}.pulled.jsonl`);
    const digest = readJson<Digest>(digestFile);
    const pulled = fs.existsSync(pulledFile) ? readJsonl<PulledArticle>(pulledFile) : [];
    if (!digest && !pulled.length) continue;
    // With no digest, the run's date is that of the pull.
    const date = digest?.date
      ?? readJson<SpooledWindow>(path.join(dirs.spool, `${user}.window.json`))?.to.slice(0, 10) ?? today;
    putRun(date, user, digest, pulled);
    if (digest) dates.add(date);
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
  return { done, dates: [...dates].sort() };
}

function message(config: Config, date: string): string {
  const counts = config.channels.flatMap(({ id: user }) => {
    const digest = readStoredDigest(date, user);
    return digest ? [`${user} ${digest.stats.selected}`] : [];
  });
  return `${date}: ${counts.join(", ")}`;
}

/** With push false, commit only: the commit stays in the clone, for a test
 * host that must not write to the data repository. */
/**
 * Pushes, and when the remote has commits this clone lacks (another host,
 * or an edit on GitHub), rebases onto them and pushes again. Each day's
 * files have their own paths, so the rebase only conflicts when two hosts
 * wrote the same person's same day; then it is undone and reported.
 */
function pushRebasing(log: Logger, branch: string, env: NodeJS.ProcessEnv): boolean {
  const push = () => git(["push", "--quiet", "origin", `HEAD:${branch}`], { check: false, env });
  let pushed = push();
  if (pushed.status === 0) return true;
  if (git(["fetch", "--quiet", "origin", branch], { check: false, env }).status === 0) {
    if (git(["rebase", "--quiet", `origin/${branch}`], { check: false }).status === 0) {
      log.info("rebased onto the remote", { branch });
      pushed = push();
      if (pushed.status === 0) return true;
    } else {
      git(["rebase", "--abort"], { check: false });
      log.error("rebase conflicts; resolve it by hand", { branch, path: dirs.data });
    }
  }
  log.error("push failed; the commit stays local", { branch, error: pushed.stderr.trim() });
  return false;
}

export function run(log: Logger, config: Config, push = true, requirePush = false): void {
  if (!fs.existsSync(path.join(dirs.data, ".git"))) {
    throw new Failure(`${dirs.data} is not a clone of the data repository`);
  }
  const today = now(config.timezone).date;
  const env = push ? sshEnv() : undefined;

  // A day with no digest is not archived: its weather and markets stay in
  // the spool, for a later run that day to commit with a digest.
  const anyDigest = config.channels.some((c) => fs.existsSync(path.join(dirs.spool, `${c.id}.json`)));
  if (!anyDigest) {
    log.info("no digest in the spool; nothing to commit");
  } else {
    const { done, dates } = storeSpool(config, today);
    git(["add", "--all", "--", "."]);
    if (git(["diff", "--cached", "--quiet"], { check: false }).status === 0) {
      log.info("nothing new to commit");
    } else {
      git(["commit", "--quiet", "-m", dates.map((d) => message(config, d)).join("; ")]);
      log.info("committed", { files: done.length, dates: dates.join(",") });
    }
    // Only now, once they are committed, do the spool files go.
    for (const source of done) fs.rmSync(source);
  }

  if (!env) {
    log.info("push skipped by --no-push; the commit stays local");
    return;
  }
  if (!pushRebasing(log, config.archive.branch, env) && requirePush) {
    throw new Failure("could not push the archive to the remote");
  }
}
