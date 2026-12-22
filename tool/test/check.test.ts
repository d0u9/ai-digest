// The rules that keep a wrong number or a false alarm out of a digest.

import assert from "node:assert/strict";
import { test } from "node:test";
import { type Edit, applyEdit, checkStatements, statementsOf } from "../src/check.ts";
import { Failure } from "../src/failure.ts";
import { fold } from "../src/text.ts";
import type { Spooled } from "../src/spool.ts";
import { stderrLogger } from "../src/stderr-log.ts";
import { expand, meant } from "../src/write.ts";

const article = (id: string, title: string, text = ""): Spooled => ({
  article: id, title, text, url: `https://news.example/${id}`, feed: "Example", site: "news.example",
  published: "2026-01-02T00:00:00Z", author: "", status: "sent",
});
const NEWS = [
  article("a", "Bridge opens “early”: a report"), article("b", "Ferry sinks near Springfield"),
  article("c", "Same headline"), article("d", "Same headline"), article("e", "!!!"),
];

test("the copied title confirms or corrects an article's number", () => {
  assert.equal(meant({ ref: 0, title: 'Bridge opens "early"' }, NEWS)!.article, "a", "punctuation and length do not count");
  assert.equal(meant({ ref: 0, title: "Ferry sinks" }, NEWS)!.article, "b", "the title wins over the number");
  assert.equal(meant({ ref: 3, title: "Same headline" }, NEWS)!.article, "d", "the number decides between equal titles");
  assert.equal(meant({ ref: 0, title: "Same headline" }, NEWS), null, "two articles fit");
  assert.equal(meant({ ref: 0, title: "Something else" }, NEWS), null);
  assert.equal(meant({ ref: 1, title: "Fery sinks near Springfeild" }, NEWS)!.article, "b", "a slip in copying");
  assert.equal(meant({ ref: 1, title: "Train stops in Springdale" }, NEWS), null, "another title");
  assert.equal(meant({ ref: 4, title: "!!!" }, NEWS)!.article, "e", "a title without letters");
  assert.equal(meant({ ref: 99, title: "Ferry sinks" }, NEWS)!.article, "b");
  assert.throws(() => meant({ ref: 99, title: "Something else" }, NEWS), Failure);
});

test("a note that fits no article is left out, and so is a section left empty", () => {
  const body = expand({
    summary: "s", highlights: [{ ref: 0, title: "Unknown", why: "w" }],
    groups: [
      { title: "One", summary: "", items: [{ ref: 0, title: "Unknown", note: "x" }] },
      { title: "Two", summary: "", items: [{ ref: 0, title: "Ferry sinks", note: "y" }] },
    ],
  }, NEWS, [], log);
  assert.deepEqual(body.highlights, []);
  assert.deepEqual(body.sections.map((s) => [s.title, s.items]), [["Two", [{ article: "b", note: "y" }]]]);
  assert.deepEqual(Object.keys(body.articles), ["b"]);
});

const log = stderrLogger({ level: "error", format: "text" });
const LIMITS = { min_quote: 5, most_cut: 0.5 };
const edited = (text: string, sources: string[], edit: Edit) => applyEdit(text, sources, edit, LIMITS);
const cutOut = (claim: string, quote: string, i = 0): Edit => ({ i, kind: "unsupported", claim, quote, replacement: "" });
const replaced = (claim: string, quote: string, replacement: string, i = 0): Edit => ({ i, kind: "contradicted", claim, quote, replacement });

test("a contradicted claim is replaced only on a quotation that backs the change", () => {
  const text = "12 people died, officials said.", source = [fold("On 5 May 19 people died, 1,900 fled. Published 2026-01-02")];
  assert.equal(edited(text, source, replaced("12", "19 people died", "19")), "19 people died, officials said.");
  assert.equal(edited(text, source, replaced("12 people died", "1,900 fled", "1900 people fled")), "1900 people fled, officials said.");
  assert.equal(edited(text, source, replaced("12", "21 people died", "21")), null, "invented quotation");
  assert.equal(edited(text, source, replaced("12", "5", "5")), null, "a quotation that says nothing");
  assert.equal(edited(text, source, replaced("12", "19 people died", "91")), null, "a number not in the quotation");
  assert.equal(edited(text, source, replaced("13", "19 people died", "19")), null, "a claim the text does not make");
  assert.equal(edited(text, source, replaced("12", "19 people died", " ")), null, "nothing to put in its place");
  assert.equal(edited(text, source, replaced("12 ", "19 people died", "people")), null, "said twice");
});

test("an unsupported claim is only cut out, and only when that can be looked up", () => {
  const text = "12 people died, officials said, after a storm.", source = [fold("12 people died, officials said")], near = "12 people died";
  assert.equal(edited(text, source, cutOut(", after a storm", near)), "12 people died, officials said.");
  assert.equal(edited(text, source, cutOut("after a storm.", near)), "12 people died, officials said.", "the full stop stays, the comma goes");
  assert.equal(edited(text, source, cutOut(", officials said", near)), null, "the source has it");
  assert.equal(edited(text, source, cutOut(", after a storm", "")), null, "no quotation");
  assert.equal(edited(text, source, { ...cutOut(", after a storm", near), replacement: ", after a flood" }), null, "a new claim");
  assert.equal(edited("a storm, then a storm.", source, cutOut("a storm", near)), null, "it does not say which one");
  assert.equal(edited(text, source, cutOut(",", near)), null, "no words");
  assert.equal(edited("A storm came.", source, cutOut("A storm came.", near)), null, "nothing left");
  assert.equal(edited("The report shows a wide gap in views.", source, cutOut("a wide gap in views", near)), null, "too little left");
  const title = "甲市警方：运货车倒车与围墙发生碰撞，致6人受伤", chinese = [fold(title)];
  assert.equal(edited("运货车倒车与围墙碰撞，造成6人受伤，车速过快。", chinese, cutOut("运货车倒车与围墙碰撞", title)), null, "in other words");
  assert.equal(edited("运货车倒车与围墙碰撞，车速过快。", chinese, cutOut("车速过快", title)), "运货车倒车与围墙碰撞。");
  assert.equal(edited("12人死亡，官员称。", source, cutOut("，官员称", near)), null, "a translation cannot be looked up");
});

test("the check sees the articles concerned, earlier reports and the quotations they lack", async () => {
  let input = "";
  const corrections = await checkStatements(
    [{ text: "The bridge is “safe”, opens “early” in May.", at: "a", articles: ["a"] }, { at: "b", text: "A ferry sank.", articles: ["b"] }], NEWS,
    [{ article: "z", date: "2026-01-01", title: "Bridge delayed", note: "It opens in June." }], LIMITS, "",
    async (_prompt, given) => {
      input = given;
      const near = "Bridge opens “early”";
      return { edits: [cutOut("is “safe”, ", near), cutOut(" in May", near), cutOut("early", near), cutOut("x", near, 9)] };
    }, log);
  const lines = input.trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { reported: "2026-01-01", title: "Bridge delayed", note: "It opens in June." });
  assert.deepEqual(lines.filter((l) => "n" in l).map((l) => [l.title, l.published]), NEWS.slice(0, 2).map((x) => [x.title, x.published]));
  assert.deepEqual(lines[3], { i: 0, about: [0], statement: "The bridge is “safe”, opens “early” in May.", quotes_not_found: ["safe"] });
  assert.deepEqual(corrections.map((x) => [x.at, x.after]), [["a", "The bridge opens “early”."]]);
  assert.deepEqual(corrections.map((c) => c.problems.map((p) => p.claim)), [["is “safe”, ", " in May"]]);
});

test("a wrong day is corrected from the publication time", async () => {
  const [found] = await checkStatements([{ at: "a", text: "It opened on 3 January.", articles: ["a"] }], NEWS, [],
    LIMITS, "", async () => ({ edits: [replaced("3 January", "2026-01-02", "2 January")] }), log);
  assert.equal(found!.after, "It opened on 2 January.");
});

test("a note is about its article, a summary about every article of the digest", () => {
  const items = (article: string) => [{ article, note: "n" }];
  const body = {
    summary: "s", highlights: [{ article: "b", why: "w" }], articles: Object.fromEntries(NEWS.slice(0, 2).map((a) => [a.article, a])),
    sections: [{ title: "One", summary: "x", items: items("a") }, { title: "Two", summary: "y", items: items("b") }],
  };
  assert.deepEqual(statementsOf(body, "notes").map((s) => [s.at, s.articles]), [["why/0", ["b"]], ["note/0/0", ["a"]], ["note/1/0", ["b"]]]);
  assert.deepEqual(statementsOf(body, "summaries").map((s) => [s.at, s.text, s.articles]),
    [["summary", "s", ["a", "b"]], ["section/0", "x", ["a", "b"]], ["section/1", "y", ["a", "b"]]]);
});
