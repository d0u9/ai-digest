// How steps run, and how what they give is put together.

import assert from "node:assert/strict";
import { test } from "node:test";
import type { Correction } from "../../shared/types.ts";
import type { Channel, Config } from "../src/config.ts";
import { limiter, runGraph } from "../src/graph.ts";
import type { Spooled } from "../src/spool.ts";
import { type Sifted, apply } from "../src/sift.ts";
import { stderrLogger } from "../src/stderr-log.ts";
import { type Articles, type Draft, bodyOf, combine } from "../src/work.ts";

const article = (id: string, feed = "Example"): Spooled => ({
  article: id, title: `Title of ${id}`, text: "", url: "", feed, site: "", published: "", author: "", status: "sent",
});
const list = (...ids: string[]): Articles => ({ kind: "articles", items: ids.map((id) => ({ article: article(id), feeds: 1 })), reported: [] });
const order = new Map(["a", "b", "c", "d"].map((id, n) => [id, n]));
const ids = (value: Articles) => value.items.map((i) => i.article.article);

test("articles from two steps are put together once each, in the order pulled", () => {
  const heavy: Articles = { ...list("c", "b"), items: list("c", "b").items.map((i) => ({ ...i, feeds: 3 })) };
  const both = combine([list("a", "d", "b"), heavy], order) as Articles;
  assert.deepEqual(ids(both), ["a", "b", "c", "d"]);
  assert.deepEqual(both.items.map((i) => i.feeds), [1, 3, 3, 1]);
});

const correction = (at: string, before: string, after: string): Correction => ({ at, before, after, problems: [] });
const draft = (...corrections: Correction[]): Draft => ({
  kind: "digest", source: list("a"), corrections,
  written: { summary: "s", highlights: [], sections: [{ title: "One", summary: "x", items: [{ article: "a", note: "n" }] }], articles: { a: article("a") } },
});

test("corrections of two steps are put together; the first stands where both changed a text", () => {
  const shared = correction("summary", "s", "s1");
  const [left, right] = [draft(shared, correction("note/0/0", "n", "left")), draft(shared, correction("summary", "s1", "s2"), correction("note/0/0", "n", "right"))];
  const body = bodyOf(combine([left, right], order) as Draft);
  assert.equal(body.summary, "s2");
  assert.equal(body.sections[0]!.items[0]!.note, "left");
  assert.equal(body.sections[0]!.summary, "x");
  assert.equal(left.written.summary, "s", "what was written stays");
});

test("sift keeps what a number or a title names, and counts the feeds of an event", () => {
  const input: Articles = { ...list(), items: [article("a", "One"), article("b", "Two"), article("c", "Two"), article("d", "Three")].map((a) => ({ article: a, feeds: 1 })) };
  const ref = (n: number, id: string) => ({ ref: n, title: `Title of ${id}` });
  const answer = (...events: Sifted["events"]) => apply({ events }, input);
  const one = answer({ keep: [ref(0, "a")], same: [ref(1, "b"), ref(2, "c")] });
  assert.deepEqual(one.items.map((i) => [i.article.article, i.feeds]), [["a", 2]], "two feeds, not three articles");
  assert.deepEqual(one.left_out, [{ article: "b", same_as: "a" }, { article: "c", same_as: "a" }, { article: "d" }]);
  const off = answer({ keep: [ref(0, "d")], same: [ref(1, "b")] });
  assert.deepEqual(ids({ ...input, items: off.items }), ["a", "d"], "they disagree: both");
  assert.equal(off.left_out[0]!.same_as, "d", "the title says which one is repeated");
  assert.deepEqual(answer({ keep: [ref(9, "x")], same: [ref(0, "a")] }).items, [], "names nothing");
  assert.deepEqual(answer({ keep: [ref(0, "a")], same: [] }, { keep: [ref(1, "b")], same: [ref(0, "a")] }).items.length, 2, "kept once is kept");
});

test("a step's seconds leave out the wait for its turn", async () => {
  const models = { m: { model: null, reasoning_effort: null, timeout: 0 } };
  const step = (id: string, use: string, from: string, more: object) => ({ id, use, from: [from], enabled: true, model: "m", instructions: [], ...more });
  const steps = [step("write", "write", "pulled", { select: null }), step("one", "check", "write", { target: "notes", min_quote: 5, most_cut: 0.5 }), step("two", "check", "write", { target: "summaries", min_quote: 5, most_cut: 0.5 })];
  const answer = { summary: "s", highlights: [], groups: [{ title: "G", summary: "g", items: [{ ref: 0, title: "Title of a", note: "n" }] }] };
  const { runs } = await runGraph(steps, list("a"), {
    config: { parallel: 1, models } as unknown as Config, channel: { id: "alice", sections: [], instructions: [] } as unknown as Channel, date: "2026-01-02", prompts: new Map(), log: stderrLogger({ level: "error", format: "text" }),
    ask: ({ use }) => async <T>() => {
      if (use === "write") return answer as T;
      await new Promise((r) => setTimeout(r, 1000));
      return { edits: [] } as T;
    },
  }, () => {});
  assert.deepEqual(runs.map((r) => r.seconds), [0, 1, 1]);
});

test("only so many run at once, and a failure lets the next one in", async () => {
  const inTurn = limiter(2);
  let now = 0, most = 0;
  const task = (fail: boolean) => inTurn(async () => {
    most = Math.max(most, ++now);
    await new Promise((r) => setTimeout(r, 5));
    now--;
    if (fail) throw new Error("no");
  });
  const ended = await Promise.allSettled([true, false, true, false, false].map(task));
  assert.equal(most, 2);
  assert.deepEqual(ended.map((e) => e.status), ["rejected", "fulfilled", "rejected", "fulfilled", "fulfilled"]);
});
