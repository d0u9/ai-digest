// The news data contract: its examples keep it, and breaking it is noticed.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CONTRACT, contractProblems } from "./contract.ts";

const EXAMPLES = path.join(CONTRACT, "examples");
/** The one example whose path starts so; the rest of its name is a hash. */
const example = (start: string) => {
  const found = fs.readdirSync(EXAMPLES, { recursive: true, encoding: "utf8" }).filter((f) => f.startsWith(start));
  assert.equal(found.length, 1, start);
  return found[0]!;
};
const ISSUE = example("channels/alice/issues/2026-09-27.");
const ARCHIVE = example("channels/alice/archive-2026-09.");
const CHANNEL = example("channels/alice/channel.");

/** The problems found in a copy of the examples after `change`. */
function after(change: (root: string) => void): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ai-digest-contract-"));
  try {
    fs.cpSync(EXAMPLES, root, { recursive: true });
    change(root);
    return contractProblems(root).join("\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const edit = (file: string, from: string | RegExp, to: string) => (root: string) => {
  const name = path.join(root, file);
  const text = fs.readFileSync(name, "utf8");
  const changed = text.replace(from, to);
  assert.notEqual(changed, text, `nothing to change in ${file}`);
  fs.writeFileSync(name, changed);
};

test("the contract's examples keep the contract", () => {
  assert.deepEqual(contractProblems(EXAMPLES), []);
});

const BROKEN: [string, (root: string) => void, RegExp][] = [
  ["an unknown field", edit(ISSUE, '"summary"', '"extra": 1, "summary"'), /unevaluated properties/],
  ["an unknown field in an entry", edit(ARCHIVE, '"headline"', '"extra": 1, "headline"'), /unevaluated properties/],
  ["another version", edit(ISSUE, '"version": 1', '"version": 2'), /version must be equal to constant/],
  ["a null", edit(ISSUE, /"articles_received": \d+/, '"articles_received": null'), /articles_received must be integer/],
  ["an empty text", edit(ISSUE, /"why": "[^"]*"/, '"why": ""'), /why must match pattern/],
  ["a time without its offset", edit(ISSUE, "+02:00", ""), /generated_at must match pattern/],
  ["a link that is not http", edit(ISSUE, "https://news.example", "javascript://news.example"), /url must match pattern/],
  ["a link with a password", edit(ISSUE, "https://news.example", "https://a:b@news.example"), /url must match pattern/],
  ["a link with a space", edit(ISSUE, "example/bridge", "example/the bridge"), /url must match pattern/],
  ["a title of two lines", edit(ISSUE, "Bridge opening", "Bridge\\nopening"), /must match pattern/],
  ["a story without an article", edit(ISSUE, /"articles": \[[^\]]*\]/, '"articles": []'), /articles must NOT have fewer/],
  ["a path upwards", edit(ARCHIVE, '"issues/', '"../issues/'), /href must match pattern/],
  ["a reference to no story", edit(ISSUE, '"story": "bridge"', '"story": "nowhere"'), /stories and the ids naming them differ/],
  ["a story named twice in a section", edit(ISSUE, '"notice"', '"notice", "bridge"'), /names a story twice/],
  ["a wrong number of stories", (root) => [ISSUE, ARCHIVE].forEach((f) => edit(f, '"stories": 3', '"stories": 4')(root)), /not the number of stories/],
  ["an entry that differs from its issue", edit(ISSUE, "07:30:12", "09:00:00"), /head differs from its entry/],
  ["a stale latest", edit(CHANNEL, "07:30:12", "06:00:00"), /latest is not the newest issue/],
  ["a wrong period", edit(CHANNEL, '"from": "2026-09-26"', '"from": "2026-09-01"'), /from or to is wrong/],
  ["overlapping archives", edit(CHANNEL, '"to": "2026-08-31"', '"to": "2026-09-26"'), /archives overlap/],
  ["a renamed channel its index missed", edit("index.json", '"title": "alice"', '"title": "Alice"'), /title differs from the index/],
  ["a missing issue", (root) => fs.rmSync(path.join(root, ISSUE)), /2026-09-27\.\w+\.json: missing/],
];

for (const [name, change, expected] of BROKEN) {
  test(`the contract check finds ${name}`, () => assert.match(after(change), expected));
}
