// index: generate the website's data from the data repository (DESIGN 9.1).
//
//     <web>/data/index.json                    people, months, the latest weather and markets, links, clocks, holidays
//     <web>/data/months/YYYY-MM.json           each day of the month
//     <web>/data/days/YYYY/MM/DD/<user>.json   the digests, joined with their articles
//     <web>/data/latest.json                   each person's newest digest, for other readers
//
// By default only the latest month is rebuilt, and any whose days or people no
// longer match the data repository; `--all` rebuilds every month.

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Latest, Markets, Month, SiteIndex, Weather } from "../../shared/types.ts";
import { type Config, dashboardFor, dayDir, dirs, log, now, ordered, readJson, writeJson } from "./common.ts";
import { allDates, digestUsers, readDigest, readMarkets, readStoredDigest, readWeather } from "./store.ts";

function dayEntry(config: Config, date: string): Month["days"][number] {
  const weather = readWeather(date);
  const digests: Month["days"][number]["digests"] = {};
  for (const user of ordered(config, digestUsers(date))) {
    const d = readDigest(date, user)!;
    const first = d.highlights[0];
    digests[user] = {
      selected: Object.keys(d.articles).length,
      summary: d.summary,
      top: first ? d.articles[first.article]?.title ?? "" : "",
    };
  }
  return {
    date,
    weather: weather ? weather.places.map((p) => ({ name: p.name, ...p.today })) : [],
    digests,
  };
}

function buildMonth(config: Config, month: string, dates: string[]): Month {
  const entries = [...dates].sort().reverse().map((d) => dayEntry(config, d));
  return {
    version: 1, month,
    users: ordered(config, entries.flatMap((e) => Object.keys(e.digests))),
    days: entries,
  };
}

/**
 * Writes a month's digests into the web root, each joined with its articles.
 * Anything there that the data repository no longer has -- a day or a
 * person's digest deleted or rerun away -- is removed, or the site would keep
 * serving it.
 */
function copyDays(month: string, dates: string[]): void {
  const days = path.join(dirs.web, "data", "days");
  const monthDir = path.join(days, ...month.split("-"));
  const keep = new Set(dates.map((date) => dayDir(days, date)));
  for (const name of fs.existsSync(monthDir) ? fs.readdirSync(monthDir) : []) {
    const stale = path.join(monthDir, name);
    if (!keep.has(stale)) fs.rmSync(stale, { recursive: true, force: true });
  }
  for (const date of dates) {
    const target = dayDir(days, date);
    fs.mkdirSync(target, { recursive: true });
    const names = digestUsers(date).map((u) => `${u}.json`);
    for (const name of fs.readdirSync(target)) {
      if (!names.includes(name)) fs.rmSync(path.join(target, name), { force: true });
    }
    // writeJson renames into place: a browser never reads half a file.
    for (const user of digestUsers(date)) writeJson(path.join(target, `${user}.json`), readDigest(date, user));
  }
}

/** Whether a month file lists the days and digests the data repository has. A
 * digest archived late, or one that came with a rebase, makes it stale. */
function matches(built: Month, dates: string[]): boolean {
  const listed = new Map(built.days.map((d) => [d.date, Object.keys(d.digests).sort()]));
  return isDeepStrictEqual(listed, new Map(dates.map((d) => [d, digestUsers(d).sort()])));
}

export function run(config: Config, rebuildAll = false): void {
  const allDays = allDates();
  const byMonth = new Map<string, string[]>();
  for (const date of allDays) {
    const month = date.slice(0, 7);
    byMonth.set(month, [...(byMonth.get(month) ?? []), date]);
  }
  const months = [...byMonth.keys()].sort().reverse();
  const rebuild = new Set(rebuildAll ? months : months.slice(0, 1));

  const data = path.join(dirs.web, "data");
  const summaries: SiteIndex["months"] = [];
  let rebuilt = 0;
  for (const month of months) {
    const file = path.join(data, "months", `${month}.json`);
    let built = rebuild.has(month) ? null : readJson<Month>(file);
    if (!built || !matches(built, byMonth.get(month)!)) {
      copyDays(month, byMonth.get(month)!);
      built = buildMonth(config, month, byMonth.get(month)!);
      writeJson(file, built, undefined);
      rebuilt++;
    }
    summaries.push({ month, days: built.days.length, users: built.users });
  }

  let weather: Weather | null = null;
  for (const date of [...allDays].reverse()) {
    weather = readWeather(date);
    if (weather) break;
  }
  let markets: Markets | null = null;
  for (const date of [...allDays].reverse()) {
    markets = readMarkets(date);
    if (markets) break;
  }
  const index: SiteIndex = {
    version: 1,
    generated_at: now(config).iso,
    users: ordered(config, [...Object.keys(config.users), ...summaries.flatMap((s) => s.users)]),
    months: summaries,
    latest: { date: allDays.at(-1) ?? null, weather, markets },
    markets: config.markets,
    links: config.links,
    clocks: config.clocks,
    holidays: config.holidays,
    dashboards: Object.fromEntries(Object.keys(config.users).map((u) => [u, dashboardFor(config, u)])),
  };
  writeJson(path.join(data, "index.json"), index, undefined);

  // Last, so every digest it points at is already in place.
  const latest: Latest = { generated_at: index.generated_at, digests: {} };
  for (const date of [...allDays].reverse()) {
    for (const user of digestUsers(date)) {
      if (latest.digests[user]) continue;
      const d = readStoredDigest(date, user)!;
      latest.digests[user] = { date, generated_at: d.generated_at, path: `days/${date.replaceAll("-", "/")}/${user}.json` };
    }
  }
  latest.digests = Object.fromEntries(ordered(config, Object.keys(latest.digests)).map((u) => [u, latest.digests[u]!]));
  writeJson(path.join(data, "latest.json"), latest);
  log("index", `${months.length} months, rebuilt ${rebuilt}`);
}
