// What the configuration accepts, and where it says a mistake is.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { collect } from "../src/collect.ts";
import { Failure } from "../src/failure.ts";
import { writeJson } from "../src/files.ts";
import { zoned } from "../src/time.ts";
import { checkedConfig, loadConfig, ordered, sourceKey, stepsOf } from "../src/config.ts";
import { stderrLogger } from "../src/stderr-log.ts";

const EXAMPLE = {
  version: 1,
  models: { main: { model: "example-model" } },
  sources: { rss: { use: "freshrss", url: "https://rss.example.com" } },
  pipelines: { daily: [{ id: "write", use: "write", model: "main" }] },
  channels: [{ id: "alice", source: { name: "rss", account: "alice" }, pipeline: "daily", instructions: ["shared.md"] }],
};
const log = stderrLogger({ level: "error", format: "text" });
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-digest-config-"));
after(() => fs.rmSync(root, { recursive: true, force: true }));

function load(change: object) {
  fs.writeFileSync(path.join(root, "config.json"), JSON.stringify({ ...EXAMPLE, ...change }));
  return loadConfig(root);
}
const alice = (more: object) => ({ channels: [{ ...EXAMPLE.channels[0], ...more }] });
const daily = (...steps: object[]) => ({ pipelines: { daily: steps } });
const write = { id: "write", use: "write", model: "main" };
const sift = { id: "sift", use: "sift", model: "main" };
const check = { id: "check", use: "check", model: "main", target: "notes" };

test("what is left out has its default", () => {
  const config = load({});
  assert.equal(config.timezone, "UTC");
  assert.equal(config.parallel, 2);
  assert.deepEqual(config.log, { level: "info", format: "text" });
  assert.deepEqual(config.archive, { branch: "main" });
  assert.deepEqual(config.models.main, { model: "example-model", reasoning_effort: null, timeout: 900 });
  assert.deepEqual(config.sources.rss, {
    use: "freshrss", url: "https://rss.example.com", timeout: 30, since: "24h", max_window: "7d", max_chars: 4000, unread_only: false,
  });
  assert.deepEqual(config.channels, [{
    id: "alice", title: null, source: { name: "rss", account: "alice", skip_feeds: [] }, pipeline: "daily", sections: [], instructions: ["shared.md"],
  }]);
  assert.deepEqual(config.pipelines.daily, [{ use: "write", id: "write", from: [], enabled: true, model: "main", select: null, instructions: [] }]);
});

test("a mistake is an error that says where it is", () => {
  const cases: [object, RegExp][] = [
    [{ version: 2 }, /version 2 is not supported; this program reads version 1/],
    [{ users: {} }, /users is not known; have: version/],
    [{ timezone: "Nowhere" }, /timezone: "Nowhere" is not a time zone/],
    [{ channels: undefined }, /channels is required/],
    [{ channels: [] }, /at least one channel/],
    [{ channels: [EXAMPLE.channels[0], EXAMPLE.channels[0]] }, /channels: "alice" is there twice/],
    [alice({ id: "weather" }), /weather cannot be an id/],
    [alice({ id: "../up" }), /channels\[0\]\.id must be a name/],
    [alice({ pipeline: "dayly" }), /channels\[0\]\.pipeline: nothing in pipelines is named "dayly"; have: daily/],
    [alice({ source: { name: "rss" } }), /channels\[0\]\.source\.account is required/],
    [alice({ source: { name: "web", account: "alice" } }), /channels\[0\]\.source\.name: nothing in sources is named "web"/],
    [alice({ source: "rss" }), /channels\[0\]\.source\.name/],
    [alice({ instructions: ["../secret.md"] }), /channels\[0\]\.instructions\[0\] must be the name of a \.md file/],
    [{ models: { main: { effort: "low" } } }, /models\.main\.effort is not known; have: model, reasoning_effort, timeout/],
    [{ models: { main: { timeout: -1 } } }, /models\.main\.timeout must be a whole number, at least 0, not -1/],
    [{ sources: { rss: { use: "atom" } } }, /sources\.rss\.use must be one of freshrss, not "atom"/],
    [{ sources: { rss: { use: "freshrss", url: "https://rss.example.com", since: "soon" } } }, /not a duration: "soon"/],
    [daily({ ...write, model: "big" }), /pipelines\.daily\[0\]\.model: nothing in models is named "big"; have: main/],
    [daily({ ...write, use: "wrte" }), /pipelines\.daily\[0\]\.use must be one of drop-reported, sift, write, check/],
    [daily(write, { ...check, id: "write" }), /pipelines\.daily: "write" is there twice/],
    [daily(), /exactly one step that writes the digest and is not switched off, not 0/],
    [daily({ ...write, enabled: false }, check), /exactly one step that writes/],
    [daily(write, { ...write, id: "again", from: ["pulled"] }), /exactly one step that writes the digest and is not switched off, not 2/],
    [daily(check, write), /pipelines\.daily: check \(check\) takes digest, but pulled gives articles/],
    [daily({ ...write, from: ["check"] }, check), /pipelines\.daily\[0\]\.from\[0\]: nothing in the steps before it is named "check"; have: pulled/],
    [daily({ ...write, from: ["write"] }), /nothing in the steps before it is named "write"/],
    [daily({ ...write, id: "pulled" }), /cannot be a step's id/],
    [daily(sift, { ...write, from: ["pulled"] }), /nothing takes the articles of sift/],
    [{ log: { level: "loud" } }, /log\.level must be one of debug, info, warn, error/],
    [daily({ ...sift, least_kept: 2 }, write), /least_kept must be a number from 0 to 1/],
    [{ parallel: 0 }, /parallel must be a whole number, at least 1/],
    [daily(write, { id: "reported", use: "drop-reported" }), /reported \(drop-reported\) takes articles, but write gives digest/],
    [{ collect: [{ use: "weather", places: [{ name: "Springfield" }] }] }, /collect\[0\]\.places\[0\]\.latitude is required/],
    [{ collect: [{ use: "markets", rates: [{ base: "euro", quote: "USD" }] }] }, /collect\[0\]\.rates\[0\]\.base must be a three-letter/],
    [{ collect: [{ use: "markets" }, { use: "markets" }] }, /collect: "markets" is there twice/],
  ];
  for (const [change, message] of cases) {
    assert.throws(() => load(change), (e) => e instanceof Failure && message.test(e.message), JSON.stringify(change));
  }
});

test("renaming what a reference names: it must follow, and then all is as before", () => {
  const whole = JSON.stringify({ ...EXAMPLE, pipelines: { daily: [{ ...sift, id: "first" }, { ...write, from: ["first"] }] } });
  const cases: [string, string, string, RegExp][] = [
    ["models", '"main":{', '"model":"main"', /pipelines\.daily\[0\]\.model: nothing in models is named "main"; have: renamed/],
    ["sources", '"rss":{', '"name":"rss"', /channels\[0\]\.source\.name: nothing in sources is named "rss"; have: renamed/],
    ["pipelines", '"daily":[', '"pipeline":"daily"', /channels\[0\]\.pipeline: nothing in pipelines is named "daily"; have: renamed/],
    ["steps", '"id":"first"', '"from":["first"]', /pipelines\.daily\[1\]\.from\[0\]: nothing in the steps before it is named "first"; have: pulled, renamed/],
  ];
  for (const [kind, definition, use, message] of cases) {
    const rename = (json: string, text: string) => json.replaceAll(text, text.replace(/"(main|rss|daily|first)"/, '"renamed"'));
    const only = rename(whole, definition);
    assert.notEqual(only, whole, kind);
    assert.throws(() => load(JSON.parse(only) as object), message, kind);
    assert.equal(load(JSON.parse(rename(only, use)) as object).channels.length, 1, kind);
  }
});

test("a step takes from the one before it, and past one that is switched off", () => {
  const from = (...steps: object[]) => { const c = load(daily(...steps)); return stepsOf(c, c.channels[0]!).map((s) => [s.id, s.from]); };
  const reported = { id: "reported", use: "drop-reported" };
  assert.deepEqual(from(reported, sift, write, check), [["reported", ["pulled"]], ["sift", ["reported"]], ["write", ["sift"]], ["check", ["write"]]]);
  assert.deepEqual(from(reported, { ...sift, enabled: false }, write), [["reported", ["pulled"]], ["write", ["reported"]]]);
  assert.deepEqual(from(reported, { ...sift, enabled: false }, { ...write, from: ["reported", "sift"] }), [["reported", ["pulled"]], ["write", ["reported"]]]);
});

test("config checks the prompts too, which only digest needs", () => {
  load({});
  const saved = process.env.AI_DIGEST_CONFIG;
  process.env.AI_DIGEST_CONFIG = root;
  try {
    assert.throws(() => checkedConfig(), /shared\.md is missing or empty/);
    fs.mkdirSync(path.join(root, "prompts"));
    fs.writeFileSync(path.join(root, "prompts/shared.md"), "Prefer local news.\n");
    assert.equal(checkedConfig().channels[0]!.title, "alice", "printed with nothing left out");
    assert.deepEqual(checkedConfig().pipelines.daily![0]!.from, ["pulled"]);
  } finally {
    if (saved === undefined) delete process.env.AI_DIGEST_CONFIG; else process.env.AI_DIGEST_CONFIG = saved;
  }
});

test("a source's key changes with the source, not with the pipeline", () => {
  const key = (change: object) => { const c = load(change); return sourceKey(c, c.channels[0]!); };
  assert.equal(key({}), key(daily(write, check)));
  assert.notEqual(key({}), key(alice({ source: { name: "rss", account: "alice", skip_feeds: ["example.net"] } })));
  assert.notEqual(key({}), key({ sources: { rss: { ...EXAMPLE.sources.rss, max_chars: 100 } } }));
});

test("configured channels come first, in their order", () => {
  const config = load({ channels: ["bob", "alice"].map((id) => ({ ...EXAMPLE.channels[0], id })) });
  assert.deepEqual(ordered(config, ["zoe", "alice", "carol", "bob"]), ["bob", "alice", "carol", "zoe"]);
});

test("the README's example is a valid configuration", () => {
  const readme = fs.readFileSync(path.resolve(import.meta.dirname, "../../README.md"), "utf8");
  const example = JSON.parse(/^## Configuration$[^]*?```json\n([^]*?)```/m.exec(readme)![1]!) as object;
  assert.equal(load(example).channels[0]!.title, "Alice");
});

test("a later call of the day fetches nothing that an earlier one saved", async () => {
  const moment = zoned(Date.parse("2026-01-02T00:00:00Z"), "UTC");
  const place = { name: "Springfield", latitude: 1, longitude: 2 };
  const saved = { AI_DIGEST_SPOOL: process.env.AI_DIGEST_SPOOL, AI_DIGEST_DATA: process.env.AI_DIGEST_DATA };
  const fetched: string[] = [], real = globalThis.fetch;
  Object.assign(process.env, { AI_DIGEST_SPOOL: root, AI_DIGEST_DATA: root });
  globalThis.fetch = async (url) => { fetched.push(String(url)); throw new Error("offline"); };
  try {
    writeJson(path.join(root, "weather.json"), { date: moment.date, places: [place] });
    const wanted = (places: object[]) => load({ collect: [{ use: "weather", places }] }).collect;
    await collect(log, wanted([place]), moment);
    assert.equal(fetched.length, 0);
    await collect(log, wanted([place, { ...place, name: "Shelbyville" }]), moment);
    assert.equal(fetched.length, 1, "a place added since is fetched the same day");
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

test("a log record has a level, its message and named fields", () => {
  const write = process.stderr.write, lines: string[] = [];
  process.stderr.write = ((line: string) => { lines.push(line); return true; }) as typeof process.stderr.write;
  try {
    const text = stderrLogger({ level: "warn", format: "text" }).with({ command: "pull" });
    text.info("not shown");
    text.warn("a message", { channel: "alice", path: "a b", count: 2, none: undefined });
    stderrLogger({ level: "debug", format: "json" }, { command: "pull" }).debug("a message", { count: 2 });
  } finally {
    process.stderr.write = write;
  }
  assert.equal(lines[0], 'warn: a message command=pull channel=alice path="a b" count=2\n');
  const { time, ...record } = JSON.parse(lines[1]!) as Record<string, unknown>;
  assert.ok(typeof time === "string");
  assert.deepEqual(record, { level: "debug", message: "a message", command: "pull", count: 2 });
  assert.equal(lines.length, 2);
});
