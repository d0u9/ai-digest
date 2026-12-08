// migrate: convert the data repository from the layout before DESIGN 5.1,
// one directory per day with everything in it, to one tree per kind.
//
//     YYYY/MM/DD/<user>.json            digests/ and articles/
//     YYYY/MM/DD/<user>.pulled.jsonl    pulls/ and articles/
//     YYYY/MM/DD/weather.json           weather/
//     YYYY/MM/DD/markets.json           markets/, without its history
//
// Each old day is written through store.ts and then removed, and the result
// is one commit, which the next archive pushes. With no old day left it does
// nothing, so it is safe to run on every install.

import fs from "node:fs";
import path from "node:path";
import type { Digest, Markets, PulledArticle, Weather } from "../../shared/types.ts";
import { git } from "./archive.ts";
import { Failure, dayDir, days, dirs, log, readJson, readJsonl } from "./common.ts";
import { putMarkets, putRun, putWeather } from "./store.ts";

const SHARED = new Set(["weather.json", "markets.json"]);

function migrateDay(date: string): void {
  const directory = dayDir(dirs.data, date);
  const files = fs.readdirSync(directory);
  const weather = readJson<Weather>(path.join(directory, "weather.json"));
  if (weather) putWeather(weather);
  const markets = readJson<Markets>(path.join(directory, "markets.json"));
  if (markets) putMarkets(markets);
  const users = new Set(files.filter((n) => !SHARED.has(n)).flatMap((n) => {
    const m = /^(.+?)(\.pulled\.jsonl|\.json)$/.exec(n);
    return m ? [m[1]!] : [];
  }));
  for (const user of [...users].sort()) {
    const digest = readJson<Digest>(path.join(directory, `${user}.json`));
    const pulledFile = path.join(directory, `${user}.pulled.jsonl`);
    const pulled = fs.existsSync(pulledFile) ? readJsonl<PulledArticle>(pulledFile) : [];
    putRun(date, user, digest, pulled);
  }
  fs.rmSync(directory, { recursive: true });
}

/** Removes the year and month directories the old days leave empty. */
function prune(): void {
  for (const y of fs.readdirSync(dirs.data).filter((n) => /^\d{4}$/.test(n))) {
    const year = path.join(dirs.data, y);
    for (const m of fs.readdirSync(year)) {
      const month = path.join(year, m);
      if (!fs.readdirSync(month).length) fs.rmdirSync(month);
    }
    if (!fs.readdirSync(year).length) fs.rmdirSync(year);
  }
}

export function run(): void {
  if (!fs.existsSync(path.join(dirs.data, ".git"))) {
    throw new Failure(`${dirs.data} is not a clone of the data repository`);
  }
  const old = days(dirs.data);
  if (!old.length) {
    log("migrate", "nothing to migrate");
    return;
  }
  for (const date of old) migrateDay(date);
  prune();
  git(["add", "--all", "--", "."]);
  if (git(["diff", "--cached", "--quiet"], { check: false }).status !== 0) {
    git(["commit", "--quiet", "-m", `migrate ${old.length} days to one tree per kind`]);
  }
  log("migrate", `migrated ${old.length} days; the next archive pushes them`);
}
