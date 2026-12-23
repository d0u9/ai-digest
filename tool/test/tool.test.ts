// End-to-end tests with a fake codex, a fake FreshRSS and a local data
// repository. Run from tool/: npm test

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { Article, Digest, NewsChannel, NewsIndex, NewsIssue, PulledArticle } from "../../shared/types.ts";
import * as archive from "../src/archive.ts";
import { articleId } from "../src/article.ts";
import { Failure } from "../src/failure.ts";
import { writeJson } from "../src/files.ts";
import { zoned } from "../src/time.ts";
import { loadConfig } from "../src/config.ts";
import * as digest from "../src/digest.ts";
import * as indexer from "../src/indexer.ts";
import { fetchMarkets } from "../src/markets.ts";
import * as notify from "../src/notify.ts";
import type { Api, Item } from "../src/freshrss.ts";
import * as pull from "../src/pull.ts";
import { stderrLogger } from "../src/stderr-log.ts";
import * as store from "../src/store.ts";
import { contractProblems } from "./contract.ts";

const FAKE_CODEX = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv;
const out = args[args.indexOf("--output-last-message") + 1];
const schema = JSON.parse(fs.readFileSync(args[args.indexOf("--output-schema") + 1], "utf8"));
if (args[args.indexOf("--disable") + 1] !== "shell_tool") { process.stderr.write("codex has a shell\\n"); process.exit(1); }
const input = fs.readFileSync(0, "utf8");
process.stdout.write("echoed input: " + input);
if (process.env.FAKE_HELPER) require("node:child_process").spawn("sleep", ["20"], { stdio: "inherit" }).unref();
if (schema.properties.edits) {
  if (process.env.FAKE_CHECK_ANSWER) { fs.writeFileSync(out, process.env.FAKE_CHECK_ANSWER); process.exit(0); }
  if (process.env.FAKE_CHECK_SAVED && !fs.existsSync(process.env.FAKE_CHECK_SAVED + ".during")) fs.copyFileSync(process.env.FAKE_CHECK_SAVED, process.env.FAKE_CHECK_SAVED + ".during");
  if (process.env.FAKE_CHECK_HANG) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20000);
  if (process.env.FAKE_CHECK_FAIL) { process.stderr.write("check broke\\n"); process.exit(1); }
  const about = input.split("\\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => "i" in l);
  const wrong = process.env.FAKE_CHECK ? about.filter((l) => l.statement === "n") : [];
  fs.writeFileSync(out, JSON.stringify({ edits: wrong.map((l) => ({
    i: l.i, kind: "contradicted", claim: "n", quote: process.env.FAKE_CHECK, replacement: "right",
  })) }));
  process.exit(0);
}
if (schema.properties.events) {
  if (process.env.FAKE_SIFT_FAIL) process.exit(1);
  if (process.env.FAKE_SIFT_ANSWER) { fs.writeFileSync(out, process.env.FAKE_SIFT_ANSWER); process.exit(0); }
  const all = input.split("\\n").filter(Boolean).map((l) => JSON.parse(l)), ref = (l) => ({ ref: l.n, title: l.title });
  // Keeps all but the last, which the first repeats, and never mentions the one before it.
  fs.writeFileSync(out, JSON.stringify({ events: all.slice(0, -2).map((l, i) => ({ keep: [ref(l)], same: i ? [] : [ref(all.at(-1))] })) }));
  process.exit(0);
}
if (process.env.FAKE_CODEX_FAIL) { process.stderr.write("codex broke\\n"); process.exit(1); }
const lines = input.split("\\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => "n" in l);
const title = (schema.properties.groups.items.properties.title.enum ?? ["Misc"]).at(-1);
fs.writeFileSync(out, JSON.stringify({
  summary: "s", highlights: [{ ref: 0, title: lines[0].title, why: "w" }],
  groups: [{ title, summary: "g", items: lines.map((l) => ({ ref: l.n, title: l.title, note: "n" })) }],
}));
`;

const channel = (id: string, more: object = {}) =>
  ({ id, source: { name: "rss", account: id }, pipeline: "daily", instructions: ["shared.md"], ...more });

const CONFIG = {
  version: 1,
  timezone: "UTC",
  models: { main: {}, checker: { timeout: 300 } },
  sources: { rss: { use: "freshrss", url: "http://freshrss.invalid" } },
  pipelines: {
    daily: [
      { id: "reported", use: "drop-reported", days: 3 },
      { id: "write", use: "write", model: "main" },
      { id: "check-notes", use: "check", from: ["write"], model: "checker", target: "notes" },
      { id: "check-summaries", use: "check", from: ["write"], model: "checker", target: "summaries" },
    ],
  },
  channels: [
    channel("alice", { source: { name: "rss", account: "alice", skip_feeds: ["skip.example"] }, sections: ["World", "Other"] }),
    channel("bob"),
  ],
};
/** Writes CONFIG with `change` made to it as the configuration. */
const configure = (change: object) => fs.writeFileSync(dir("config/config.json"), JSON.stringify({ ...CONFIG, ...change }));

const item = (n: number, host = "news.example"): Item => ({
  title: `Story ${n}`,
  published: 1790000000 + n,
  canonical: [{ href: `https://${host}/${n}?utm_source=x` }],
  origin: { title: host, htmlUrl: `https://${host}/` },
  summary: { content: `<p>Body ${n}</p><script>x</script>` },
});

const source = (items: Item[]): Api => ({
  async login() {},
  async *items() { yield* items; },
});

const log = stderrLogger({ level: "info", format: "text" });

let root = "";
let saved: NodeJS.ProcessEnv;
const dir = (name: string) => path.join(root, name);
const read = <T>(file: string): T => JSON.parse(fs.readFileSync(file, "utf8")) as T;

beforeEach(() => {
  saved = { ...process.env };
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-digest-test-"));
  for (const d of ["config/prompts", "spool", "web", "secrets/freshrss", "bin"]) {
    fs.mkdirSync(dir(d), { recursive: true });
  }
  fs.writeFileSync(dir("config/config.json"), JSON.stringify(CONFIG));
  fs.writeFileSync(dir("config/prompts/shared.md"), "Prefer local news.\n");
  for (const u of ["alice", "bob"]) fs.writeFileSync(dir(`secrets/freshrss/${u}`), "pw\n");
  fs.writeFileSync(dir("secrets/deploy_key"), "");
  fs.writeFileSync(dir("bin/codex"), FAKE_CODEX, { mode: 0o755 });
  git(["init", "-q", "--bare", "-b", "main", dir("remote")]);
  git(["clone", "-q", dir("remote"), dir("data")]);
  for (const k of ["config", "spool", "data", "web", "secrets"]) {
    process.env[`AI_DIGEST_${k.toUpperCase()}`] = dir(k);
  }
  process.env.PATH = dir("bin") + path.delimiter + process.env.PATH;
});

afterEach(() => {
  // Restore in place: a replaced process.env is a plain object that child
  // processes no longer search for commands, so a later test's fake codex
  // would lose to the real one on the original PATH.
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(root, { recursive: true, force: true });
});

/** Runs git for the test setup, failing loudly: without git every later
 * archive step would fail with a misleading message. */
function git(args: string[]): void {
  const r = spawnSync("git", args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.error?.message ?? r.stderr}`);
}

test("IDs ignore tracking parameters, case, default port and fragment", () => {
  const a = articleId("https://News.Example:443/a?b=2&utm_source=x&a=1#frag");
  assert.equal(a, articleId("https://news.example/a?a=1&b=2"));
  assert.equal(a.length, 12);
});

test("zoned times carry the zone's offset", () => {
  const m = zoned(Date.parse("2026-09-27T20:30:00Z"), "Asia/Tokyo");
  assert.equal(m.date, "2026-09-28");
  assert.equal(m.iso, "2026-09-28T05:30:00+09:00");
});

test("configuration rejects unknown keys", () => {
  configure({ extra: 1 });
  assert.throws(() => loadConfig(), Failure);
});

test("digest refuses to run without the shared prompt", async () => {
  fs.rmSync(dir("config/prompts/shared.md"));
  await pull.run(log, loadConfig(), "bob", source([item(1)]));
  await assert.rejects(digest.run(log, loadConfig(), "bob"), Failure);
  assert.ok(!fs.existsSync(dir("spool/bob.json")));
});

test("archive --no-push commits locally and leaves the remote alone", async () => {
  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1)]));
  await digest.run(log, config, "alice");
  fs.rmSync(dir("secrets/deploy_key"), { force: true });
  archive.run(log, config, false);
  const local = spawnSync("git", ["-C", dir("data"), "log", "--format=%s", "-1"], { encoding: "utf8" });
  assert.match(local.stdout, /alice 1/);
  const remote = spawnSync("git", ["-C", dir("remote"), "log", "--format=%s", "main"], { encoding: "utf8" });
  assert.doesNotMatch(remote.stdout, /alice/);
});

test("archive can require a successful push while keeping the local commit", async () => {
  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1)]));
  await digest.run(log, config, "alice");
  git(["-C", dir("data"), "remote", "set-url", "origin", dir("missing-remote")]);
  assert.throws(() => archive.run(log, config, true, true), /could not push/);
  const local = spawnSync("git", ["-C", dir("data"), "log", "--format=%s", "-1"], { encoding: "utf8" });
  assert.match(local.stdout, /alice 1/);
  assert.doesNotThrow(() => archive.run(log, config));
});

/** A file of one kind in the data repository, `<kind>/YYYY/MM/DD/<name>`
 * for a date, or `<kind>/<rest>/<name>` for anything else. */
function inRepo(kind: string, date: string, name: string): string {
  return path.join(dir("data"), kind, ...date.split("-"), name);
}

/** What the code under test writes to stderr while fn runs. */
async function stderrOf(fn: () => Promise<unknown>): Promise<string> {
  const write = process.stderr.write.bind(process.stderr);
  let text = "";
  process.stderr.write = ((chunk: string | Uint8Array) => { text += String(chunk); return true; }) as typeof process.stderr.write;
  try { await fn().catch(() => {}); } finally { process.stderr.write = write; }
  return text;
}

test("codex's output never reaches the log; a failure keeps it in the spool", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  assert.doesNotMatch(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /echoed input/);
  process.env.FAKE_CODEX_FAIL = "1";
  await pull.run(log, loadConfig(), "bob", source([item(2)]));
  const failed = await stderrOf(() => digest.run(log, loadConfig(), "bob"));
  assert.doesNotMatch(failed, /codex broke|echoed input|Body 2/);
  assert.match(fs.readFileSync(dir("spool/bob.write.codex-failure.txt"), "utf8"), /codex broke/);
  assert.ok(!fs.existsSync(dir("spool/bob.json")));
});

test("a daily run: pull, digest, archive, index", async () => {
  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1), item(2), item(3, "skip.example"), item(1)]));
  await digest.run(log, config, "alice");

  const d = read<Digest>(dir("spool/alice.json"));
  assert.deepEqual(d.stats, { pulled: 3, skipped: 1, sent: 2, selected: 2 });
  assert.deepEqual(d.sections.map((s) => s.title), ["Other"]);
  const pulled = fs.readFileSync(dir("spool/alice.pulled.jsonl"), "utf8").trim().split("\n")
    .map((l) => JSON.parse(l) as PulledArticle & { text?: string });
  assert.deepEqual(pulled.map((p) => p.status), ["selected", "selected", "skipped"]);
  assert.equal(pulled[0]!.text, undefined);
  const prompt = fs.readFileSync(dir(`spool/prompts/${d.run.steps!.find((s) => s.id === "write")!.prompt_sha256}.md`), "utf8");
  assert.ok(prompt.indexOf("Output rules") < prompt.indexOf("- World"));
  assert.ok(prompt.indexOf("- World") < prompt.indexOf("Prefer local news."));

  archive.run(log, config);
  const stored = read<Digest>(inRepo("digests", d.date, "alice.json"));
  assert.equal(stored.articles, undefined);
  const rows = (file: string) => fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(rows(inRepo("articles", d.date.slice(0, 7), `${d.date.slice(8)}.jsonl`)).length, 3);
  assert.deepEqual(rows(inRepo("pulls", d.date, "alice.jsonl")).map((r) => r.status), ["selected", "selected", "skipped"]);
  assert.ok(!fs.existsSync(dir("spool/alice.json")));
  const history = spawnSync("git", ["-C", dir("remote"), "log", "--format=%s", "main"], { encoding: "utf8" });
  assert.match(history.stdout, /alice 2/);

  indexer.run(log, config);
  assert.deepEqual(contractProblems(dir("web/data")), []);
  const { latest } = newsOf("alice").channel;
  assert.equal(latest!.headline, "Story 1");
  assert.deepEqual(latest!.stats, { stories: 2, articles_received: 3 });
});

test("the pull window continues from the previous digest, up to the cap", () => {
  const config = loadConfig();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const yesterday = zoned(now - 86400_000, "UTC");
  const end = zoned(now - 20 * 3600_000, "UTC");
  writeJson(inRepo("digests", yesterday.date, "bob.json"),
    { run: { window: { from: yesterday.iso, to: end.iso } } });
  const today = zoned(now, "UTC").date;
  assert.equal(pull.pullWindow(log, config, "bob", now, today), end.ms);
  const later = now + 30 * 86400_000;
  assert.equal(pull.pullWindow(log, config, "bob", later, "2099-01-01"), later - 7 * 86400_000);
});

/** Archives alice's digest of the given stories as that of `days` days ago. */
async function reportedBefore(days: number, items: Item[]): Promise<string> {
  const config = loadConfig();
  await pull.run(log, config, "alice", source(items));
  await digest.run(log, config, "alice");
  const d = read<Digest>(dir("spool/alice.json"));
  const date = zoned(Date.parse(d.date) - days * 86400_000, "UTC").date;
  store.putRun(date, "alice", { ...d, date }, []);
  return date;
}

const statuses = () => fs.readFileSync(dir("spool/alice.pulled.jsonl"), "utf8").trim().split("\n")
  .map((l) => (JSON.parse(l) as PulledArticle).status);

test("an article reported on a recent day is not sent again; codex is told of it", async () => {
  const date = await reportedBefore(3, [item(1)]);
  await pull.run(log, loadConfig(), "alice", source([item(1), item(2)]));
  // A failure keeps what the fake codex echoed, its input, in the spool.
  process.env.FAKE_CODEX_FAIL = "1";
  await assert.rejects(digest.run(log, loadConfig(), "alice"), Failure);
  const input = fs.readFileSync(dir("spool/alice.write.codex-failure.txt"), "utf8");
  assert.ok(input.includes(JSON.stringify({ reported: date, title: "Story 1", note: "n" })));
  assert.doesNotMatch(input, /Body 1/);
  delete process.env.FAKE_CODEX_FAIL;
  assert.match(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /info: compared with recent digests step=reported reported=1 days=3/);
  const d = read<Digest>(dir("spool/alice.json"));
  assert.deepEqual(Object.values(d.articles).map((a) => a.title), ["Story 2"]);
  assert.deepEqual(d.stats, { pulled: 2, skipped: 0, sent: 1, selected: 1 });
  assert.deepEqual(statuses(), ["dropped", "selected"]);
});

test("a day with only reported articles has no digest but records them", async () => {
  await reportedBefore(1, [item(1)]);
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  await digest.run(log, loadConfig(), "alice");
  assert.ok(!fs.existsSync(dir("spool/alice.json")));
  assert.deepEqual(statuses(), ["dropped"]);
});

test("recent reports leave out the day itself, older days and other people", async () => {
  const date = await reportedBefore(0, [item(1)]);
  await reportedBefore(4, [item(2)]);
  const older = await reportedBefore(2, [item(3)]);
  assert.deepEqual(store.recentlyReported(log, "alice", date, 3).map((r) => [r.date, r.title]), [[older, "Story 3"]]);
  assert.deepEqual(store.recentlyReported(log, "alice", date, 0), []);
  assert.deepEqual(store.recentlyReported(log, "bob", date, 3), []);
});

test("a damaged recent digest does not stop today's", async () => {
  const date = await reportedBefore(1, [item(1)]);
  await pull.run(log, loadConfig(), "alice", source([item(2)]));
  // Damaged only now: pull reads its window from this file and would refuse.
  fs.writeFileSync(inRepo("digests", date, "alice.json"), "<<<<<<< HEAD\n");
  assert.match(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /warn: digest not compared with today's articles step=reported date=/);
  assert.equal(read<Digest>(dir("spool/alice.json")).stats.selected, 1);
});

test("archive keeps a leftover run under its own date", async () => {
  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1)]));
  await digest.run(log, config, "alice");
  writeJson(dir("spool/alice.json"), { ...read<Digest>(dir("spool/alice.json")), date: "2026-01-02" });
  archive.run(log, config, false);
  assert.deepEqual(store.digestDates(), ["2026-01-02"]);
  assert.ok(fs.existsSync(inRepo("articles", "2026-01", "02.jsonl")));
  assert.ok(fs.existsSync(inRepo("pulls", "2026-01-02", "alice.jsonl")));
  const history = spawnSync("git", ["-C", dir("data"), "log", "--format=%s", "-1"], { encoding: "utf8" });
  assert.equal(history.stdout.trim(), "2026-01-02: alice 1");
});

test("archive dates a run with no digest by its pull", async () => {
  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1)]));
  await digest.run(log, config, "alice");
  await pull.run(log, config, "bob", source([]));
  const span = read<pull.SpooledWindow>(dir("spool/bob.window.json"));
  writeJson(dir("spool/bob.window.json"), { ...span, to: "2026-01-02T07:00:00+00:00" });
  fs.copyFileSync(dir("spool/alice.pulled.jsonl"), dir("spool/bob.pulled.jsonl"));
  archive.run(log, config, false);
  assert.ok(fs.existsSync(inRepo("pulls", "2026-01-02", "bob.jsonl")));
});

const statusOf = (d: Digest) => d.run.steps!.map((s) => s.status);

test("a note the articles contradict is corrected, and the digest says so", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1), item(2)]));
  process.env.FAKE_CHECK = "body 1";
  await digest.run(log, loadConfig(), "alice");
  const d = read<Digest>(dir("spool/alice.json"));
  assert.deepEqual(d.sections[0]!.items.map((i) => i.note), ["right", "n"], "only story 1 has the quote");
  assert.equal(d.highlights[0]!.why, "w");
  assert.deepEqual(statusOf(d), ["done", "done", "done", "done"]);
  assert.deepEqual(d.corrections, [{ at: "note/0/0", before: "n", after: "right", problems: [{ kind: "contradicted", claim: "n" }] }]);
});

test("a digest is kept as written when codex fails to check it", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  process.env.FAKE_CHECK_FAIL = "1";
  const text = await stderrOf(() => digest.run(log, loadConfig(), "alice"));
  assert.match(text, /warn: step failed, going on without it step=check-notes error=/);
  assert.doesNotMatch(text, /check broke|Body 1/);
  const d = read<Digest>(dir("spool/alice.json"));
  assert.equal(d.sections[0]!.items[0]!.note, "n");
  assert.deepEqual(statusOf(d), ["done", "done", "failed", "failed"]);
  assert.deepEqual(d.corrections, []);
  assert.deepEqual(fs.readdirSync(dir("spool")).filter((f) => f.includes("failure")).sort(),
    ["alice.check-notes.codex-failure.txt", "alice.check-summaries.codex-failure.txt"], "each step keeps its own");
});

test("an answer to the check without the form asked for does not cost the digest", async () => {
  for (const answer of ["null", "{}", '{"edits":[null]}', '{"edits":[{"i":0}]}']) {
    await pull.run(log, loadConfig(), "alice", source([item(1)]));
    process.env.FAKE_CHECK_ANSWER = answer;
    await digest.run(log, loadConfig(), "alice");
    assert.deepEqual(statusOf(read<Digest>(dir("spool/alice.json"))).slice(2), ["failed", "failed"], answer);
  }
});

test("the digest is in the spool before it is checked", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  process.env.FAKE_CHECK_SAVED = dir("spool/alice.json");
  await digest.run(log, loadConfig(), "alice");
  const during = read<Digest>(dir("spool/alice.json.during"));
  assert.equal(during.sections[0]!.items[0]!.note, "n");
  assert.equal(during.run.steps!.length, 2);
  assert.equal(read<Digest>(dir("spool/alice.json")).run.steps!.length, 4);
});

test("a check that hangs ends at its own limit", async () => {
  configure({ models: { main: {}, checker: { timeout: 1 } } });
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  process.env.FAKE_CHECK_HANG = "1";
  assert.match(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /step failed, going on without it step=check-summaries error="codex did not finish in 1 seconds/);
  assert.deepEqual(statusOf(read<Digest>(dir("spool/alice.json"))).slice(2), ["failed", "failed"]);
});

test("a digest records its pipeline: each step, its model and what was left", async () => {
  configure({ models: { main: { model: "example-model", reasoning_effort: "low" }, checker: {} } });
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  await digest.run(log, loadConfig(), "alice");
  const { run } = read<Digest>(dir("spool/alice.json"));
  assert.equal(run.pipeline, "daily");
  assert.deepEqual(run.steps!.map(({ seconds: _s, prompt_sha256: _p, ...s }) => s)[1],
    { id: "write", use: "write", from: ["reported"], select: null, instructions: [], model: "example-model", reasoning_effort: "low", timeout: 900, status: "done", articles: 1 });
  assert.deepEqual(run.steps!.map((s) => s.id), ["reported", "write", "check-notes", "check-summaries"]);
  const prompts = run.steps!.map((s) => s.prompt_sha256 && fs.readFileSync(dir(`spool/prompts/${s.prompt_sha256}.md`), "utf8").split("\n")[0]);
  assert.deepEqual(prompts, [undefined, "# Output rules", ...Array(2).fill("# Checking a digest against its articles")]);
});

test("a pipeline runs only the steps switched on, and digest sees the change without another pull", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  configure({ pipelines: { daily: CONFIG.pipelines.daily.map((s) => ({ ...s, enabled: s.use === "write" })) } });
  const text = await stderrOf(() => digest.run(log, loadConfig(), "alice"));
  assert.doesNotMatch(text, /compared with|changed after pull/);
  assert.deepEqual(read<Digest>(dir("spool/alice.json")).run.steps!.map((s) => s.id), ["write"]);
});

const sifting = { pipelines: { daily: [
  { id: "reported", use: "drop-reported" }, { id: "sift", use: "sift", model: "main", keep: 2 }, { id: "write", use: "write", model: "main" },
] } };

test("sift keeps some of the articles, and the record says which step left out the others", async () => {
  configure(sifting);
  await pull.run(log, loadConfig(), "alice", source([1, 2, 3, 4].map((n) => item(n))));
  await digest.run(log, loadConfig(), "alice");
  const d = read<Digest>(dir("spool/alice.json"));
  assert.deepEqual(d.stats, { pulled: 4, skipped: 0, sent: 2, selected: 2 });
  assert.deepEqual(d.run.steps!.map((s) => [s.id, s.articles]), [["reported", 4], ["sift", 2], ["write", 2]]);
  archive.run(log, loadConfig(), false);
  const rows = fs.readFileSync(inRepo("pulls", d.date, "alice.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(rows.map(({ article: _a, ...r }) => r),
    [{ status: "selected" }, { status: "selected" }, { status: "dropped", by: ["sift"] }, { status: "dropped", by: ["sift"], same_as: rows[0].article }]);
  assert.ok(!/same_as|"by"/.test(fs.readFileSync(inRepo("articles", d.date.slice(0, 7), `${d.date.slice(8)}.jsonl`), "utf8")));
});

test("when sift fails, everything goes on to write", async () => {
  configure(sifting);
  await pull.run(log, loadConfig(), "alice", source([1, 2, 3, 4].map((n) => item(n))));
  process.env.FAKE_SIFT_FAIL = "1";
  assert.match(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /step failed, going on without it step=sift/);
  assert.equal(read<Digest>(dir("spool/alice.json")).stats.sent, 4);
});

test("an answer to sift without the form asked for sends everything on to write", async () => {
  configure(sifting);
  const title = "Story 1";
  for (const answer of ["null", "{}", '{"events":[null]}', `{"events":[{"keep":[{"ref":0,"title":"${title}"}]}]}`, '{"events":[{"keep":[{"ref":0,"title":null}],"same":[]}]}']) {
    await pull.run(log, loadConfig(), "alice", source([1, 2, 3, 4].map((n) => item(n))));
    process.env.FAKE_SIFT_ANSWER = answer;
    await digest.run(log, loadConfig(), "alice");
    const d = read<Digest>(dir("spool/alice.json"));
    assert.deepEqual([statusOf(d), d.stats.sent], [["done", "failed", "done"], 4], answer);
  }
});

test("a helper of codex that outlives it does not hold up the digest", async () => {
  configure({ pipelines: { daily: [{ id: "write", use: "write", model: "main" }] } });
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  process.env.FAKE_HELPER = "1";
  const began = Date.now();
  await digest.run(log, loadConfig(), "alice");
  assert.ok(Date.now() - began < 10_000);
  assert.equal(read<Digest>(dir("spool/alice.json")).stats.selected, 1);
});

test("digest says so when the source was changed after pull, an earlier call", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  configure({ channels: [channel("alice", { source: { name: "rss", account: "alice", skip_feeds: ["other.example"] } })] });
  assert.match(await stderrOf(() => digest.run(log, loadConfig(), "alice")), /warn: source changed after pull/);
});

test("codex missing leaves no failure file", async () => {
  await pull.run(log, loadConfig(), "alice", source([item(1)]));
  process.env.PATH = dir("empty");
  await assert.rejects(digest.run(log, loadConfig(), "alice"), /codex not found/);
  assert.ok(!fs.readdirSync(dir("spool")).some((f) => f.endsWith(".codex-failure.txt")));
});

test("notify refuses a URL with credentials without repeating it", async () => {
  for (const url of ["http://u:t0k@127.0.0.1/", "file:///t0k", "t0k"]) {
    await assert.rejects(notify.run(log, url), (e) => e instanceof Failure && !e.message.includes("t0k"));
  }
});

test("notify POSTs once and fails on an error status", async () => {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.statusCode = req.url?.startsWith("/ok") ? 200 : 500;
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    assert.doesNotMatch(await stderrOf(() => notify.run(log, `${base}/ok?token=t0k`)), /t0k/);
    await assert.rejects(notify.run(log, `${base}/bad`), (e) => e instanceof Failure && !e.message.includes("/bad"));
  } finally {
    server.close();
  }
  assert.deepEqual(seen, ["POST /ok?token=t0k", "POST /bad"]);
});

test("markets keep the newest value of each rate and quote, and no history", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string) => Response.json(url.includes("frankfurter")
    ? { rates: { "2026-09-25": { USD: 1.2 }, "2026-09-24": { USD: 1.1 } } }
    : { chart: { result: [{
      meta: { currency: "USD", regularMarketPrice: 12, regularMarketTime: Date.parse("2026-09-25T20:00:00Z") / 1000 },
      timestamp: ["2026-09-24", "2026-09-25"].map((d) => Date.parse(`${d}T14:00:00Z`) / 1000),
      indicators: { quote: [{ close: [11, 12] }] },
    }] } }));
  const moment = zoned(Date.parse("2026-09-27T06:00:00Z"), "UTC");
  store.putMarkets((await fetchMarkets({ rates: [{ base: "EUR", quote: "USD" }], quotes: [{ name: "Example Index", symbol: "^XYZ" }] }, moment, log))!);
  const stored = store.readMarkets("2026-09-27")!;
  assert.deepEqual(stored.rates, [{ base: "EUR", quote: "USD", as_of: "2026-09-25", value: 1.2 }]);
  assert.deepEqual(stored.quotes, [{
    name: "Example Index", symbol: "^XYZ", currency: "USD", as_of: "2026-09-25T20:00:00.000Z", value: 12, previous_close: 11,
  }]);
});

test("archive rebases onto commits another host pushed, then pushes", async () => {
  const other = dir("other");
  git(["clone", "-q", dir("remote"), other]);
  fs.writeFileSync(path.join(other, "elsewhere.txt"), "x\n");
  git(["-C", other, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "from another host"]);
  git(["-C", other, "push", "-q", "origin", "HEAD:main"]);

  const config = loadConfig();
  await pull.run(log, config, "alice", source([item(1)]));
  await digest.run(log, config, "alice");
  archive.run(log, config);
  const history = spawnSync("git", ["-C", dir("remote"), "log", "--format=%s", "main"], { encoding: "utf8" });
  assert.match(history.stdout, /alice 1/);
  assert.match(history.stdout, /from another host/);
});

test("archive commits nothing on a day with no digest", () => {
  writeJson(dir("spool/weather.json"), { version: 1, date: zoned(Date.now(), "UTC").date, places: [] });
  archive.run(log, loadConfig(), false);
  const history = spawnSync("git", ["-C", dir("data"), "log", "--oneline"], { encoding: "utf8" });
  assert.equal(history.stdout.trim(), "");
  assert.ok(fs.existsSync(dir("spool/weather.json")));
});

// ---- index: what it publishes keeps the contract -------------------------------

const metadata = (title: string, more: Partial<Article> = {}): Article =>
  ({ title, url: "https://news.example/a", feed: "Example News", site: "news.example", published: "2026-01-01T00:00:00.000Z", ...more });

/** Stores a digest of one article, with `change` made to it. */
function putDigest(user: string, date: string, change: Partial<Digest> = {}): void {
  store.putRun(date, user, {
    version: 1, user, date, generated_at: `${date}T06:00:00Z`, run: {}, stats: { sent: 1, selected: 1 },
    summary: "s", highlights: [{ article: "a1", why: "w" }],
    sections: [{ title: "World", summary: "g", items: [{ article: "a1", note: "n" }] }],
    articles: { a1: metadata("Story 1") }, ...change,
  }, []);
}

/** A person's channel and the path of its file, and the path and content of their newest issue. */
function newsOf(user: string) {
  const index = read<NewsIndex>(dir("web/data/index.json"));
  const file = path.join(dir("web/data"), index.channels.find((c) => c.id === user)!.href);
  const channel = read<NewsChannel>(file);
  const issueFile = channel.latest && path.join(path.dirname(file), channel.latest.href);
  return { file, channel, issueFile, issue: issueFile ? read<NewsIssue>(issueFile) : undefined };
}

/** Every file under the web root's data, with its content. */
const published = () => new Map(fs.readdirSync(dir("web/data"), { recursive: true, encoding: "utf8" })
  .map((f) => path.join(dir("web/data"), f)).filter((f) => fs.statSync(f).isFile())
  .map((f) => [f, fs.readFileSync(f, "utf8")]));

test("index publishes every person, configured first, and every month", () => {
  putDigest("zoe", "2026-01-30"); // no longer configured
  putDigest("alice", "2026-01-30");
  putDigest("alice", "2026-01-31");
  putDigest("alice", "2026-02-01");
  indexer.run(log, loadConfig());
  assert.deepEqual(contractProblems(dir("web/data")), []);
  assert.deepEqual(read<NewsIndex>(dir("web/data/index.json")).channels.map((c) => c.id), ["alice", "bob", "zoe"]);
  const { channel } = newsOf("alice");
  assert.deepEqual(channel.archives.map((a) => [a.from, a.to, a.issues]),
    [["2026-02-01", "2026-02-01", 1], ["2026-01-30", "2026-01-31", 2]]);
  assert.equal(channel.latest!.date, "2026-02-01");
  assert.equal(newsOf("bob").channel.latest, undefined);
});

test("index leaves out what is unknown, unsafe or without metadata", () => {
  const item = (article: string, note = "") => ({ article, note });
  putDigest("alice", "2026-01-30", {
    summary: " ",
    highlights: [{ article: "gone", why: "w" }, { article: "a1", why: "" }, { article: "a1", why: "again" }],
    sections: [
      { title: "World\nnews", summary: "", items: [item("a1"), item("a1", "twice"), item("a2")] },
      { title: "", summary: "", items: [item("a1", "later"), item("a3"), item("a4")] },
      { title: "Empty", summary: "s", items: [item("gone")] },
    ],
    articles: {
      a1: metadata("Two\n lines", { url: "https://a:b@news.example/", published: "2026-01-01 00:00" }),
      a2: metadata("", { url: "javascript:alert(1)", feed: "", site: "", published: "yesterday" }),
      a4: metadata("Far", { url: "", feed: "", published: "+058000-01-01T00:00:00.000Z" }),
      a3: metadata("Spaced", { url: "https://news.example/the bridge", site: "" }),
    },
  });
  indexer.run(log, loadConfig());
  assert.deepEqual(contractProblems(dir("web/data")), []);
  const { version: _v, channel: _c, generated_at: _g, ...issue } = newsOf("alice").issue!;
  assert.deepEqual(issue, {
    id: "2026-01-30", date: "2026-01-30", headline: "Two lines", stats: { stories: 3 },
    highlights: [{ story: "a1" }],
    sections: [{ title: "World news", stories: ["a1"] }, { title: "-", stories: ["a1", "a3", "a4"] }],
    stories: {
      a1: { title: "Two lines", summary: "twice", articles: [{ title: "Two lines", source: { name: "Example News", site: "news.example" } }] },
      a3: { title: "Spaced", articles: [{
        title: "Spaced", url: "https://news.example/the%20bridge", published_at: "2026-01-01T00:00:00.000Z", source: { name: "Example News" },
      }] },
      a4: { title: "Far", articles: [{ title: "Far" }] },
    },
  });
});

test("index never changes a published file; only what differs gets a new name", () => {
  const config = loadConfig();
  putDigest("alice", "2026-01-31");
  putDigest("alice", "2026-02-01");
  putDigest("bob", "2026-02-01");
  indexer.run(log, config);
  const before = published();
  const [alice, bob] = [newsOf("alice"), newsOf("bob")];
  const inode = fs.statSync(alice.file).ino;
  indexer.run(log, config);
  assert.deepEqual([...published().keys()], [...before.keys()], "the same digests give the same files");
  assert.equal(fs.statSync(alice.file).ino, inode, "a file already there is not written again");

  putDigest("alice", "2026-02-01", { generated_at: "2026-02-01T09:00:00Z" });
  indexer.run(log, config);
  assert.deepEqual(contractProblems(dir("web/data")), []);
  const after = published();
  for (const [file, content] of before) {
    if (file !== dir("web/data/index.json")) assert.equal(after.get(file), content, file);
  }
  assert.notEqual(newsOf("alice").file, alice.file);
  assert.equal(newsOf("alice").channel.archives[1]!.href, alice.channel.archives[1]!.href);
  assert.equal(newsOf("bob").file, bob.file);
});

test("index publishes the rest when a stored file is damaged, then fails", () => {
  const config = loadConfig();
  putDigest("alice", "2026-01-30");
  putDigest("alice", "2026-01-31");
  putDigest("bob", "2026-01-31");
  const damaged = inRepo("articles", "2026-01", "30.jsonl");
  const whole = fs.readFileSync(damaged, "utf8");
  fs.appendFileSync(damaged, "<<<<<<< HEAD\n");
  assert.throws(() => indexer.run(log, config), (e) => e instanceof Failure && /1 digests could not be read/.test(e.message));
  assert.deepEqual(contractProblems(dir("web/data")), []);
  assert.deepEqual(newsOf("alice").channel.archives.map((a) => a.issues), [1]);
  assert.ok(newsOf("bob").issue);
  fs.writeFileSync(damaged, whole);
  indexer.run(log, config);
  assert.deepEqual(newsOf("alice").channel.archives.map((a) => a.issues), [2]);
});

test("index repairs a file that a power loss cut short", () => {
  putDigest("alice", "2026-01-31");
  indexer.run(log, loadConfig());
  fs.truncateSync(newsOf("alice").issueFile!, 0);
  indexer.run(log, loadConfig());
  assert.deepEqual(contractProblems(dir("web/data")), []);
});

test("index deletes a file a day after nothing leads to it, not before", () => {
  const config = loadConfig();
  const ago = (file: string, hours: number) => {
    const at = Date.now() / 1000 - hours * 3600;
    fs.utimesSync(file, at, at);
  };
  putDigest("alice", "2026-01-30");
  putDigest("alice", "2026-01-31");
  indexer.run(log, config);
  const old = newsOf("alice").issueFile!;
  const other = dir("web/data/latest.json");
  fs.writeFileSync(other, "{}");
  ago(other, 1000);

  fs.rmSync(inRepo("digests", "2026-01-31", "alice.json"));
  indexer.run(log, config);
  assert.equal(newsOf("alice").channel.latest!.date, "2026-01-30");
  assert.ok(fs.existsSync(old), "kept, however old it is, when it has only just gone out of use");
  ago(old, 23);
  indexer.run(log, config);
  assert.ok(fs.existsSync(old));
  ago(old, 25);
  indexer.run(log, config);
  assert.ok(!fs.existsSync(old));
  assert.ok(fs.existsSync(other), "only channels/ is cleaned");
  assert.deepEqual(contractProblems(dir("web/data")), []);
});

test("index keeps a file that comes back into use", () => {
  const config = loadConfig();
  putDigest("alice", "2026-01-31");
  indexer.run(log, config);
  const file = newsOf("alice").issueFile!;
  putDigest("alice", "2026-01-31", { summary: "other" });
  indexer.run(log, config);
  putDigest("alice", "2026-01-31");
  indexer.run(log, config);
  assert.equal(newsOf("alice").issueFile, file);
  putDigest("alice", "2026-01-31", { summary: "other" });
  indexer.run(log, config);
  assert.ok(Date.now() - fs.statSync(file).mtimeMs < 60_000, "its day starts again");
});
