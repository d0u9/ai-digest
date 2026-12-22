// Guards for rules in AGENTS.md; its section "Guards" lists them by name. A
// list of known violations here may only get shorter: what is on it and no
// longer found fails too.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { COLLECTORS } from "../src/collect.ts";
import { SOURCES } from "../src/sources.ts";
import { STEPS } from "../src/steps.ts";

const repo = path.resolve(import.meta.dirname, "../..");
const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8");
const src = path.join(repo, "tool/src");
const sources = new Map(fs.readdirSync(src).sort().map((name) =>
  [name, ts.createSourceFile(name, fs.readFileSync(path.join(src, name), "utf8"), ts.ScriptTarget.Latest, true)] as const));

/** Every node of every module that `pick` turns into a name, as `module: name`, once. */
function found(pick: (node: ts.Node, file: ts.SourceFile) => string | undefined): string[] {
  const names = new Set<string>();
  for (const [name, file] of sources) {
    const walk = (node: ts.Node) => {
      const picked = pick(node, file);
      if (picked !== undefined) names.add(`${name}: ${picked}`);
      ts.forEachChild(node, walk);
    };
    walk(file);
  }
  return [...names].sort();
}
const callee = (node: ts.Node) => (ts.isCallExpression(node) ? node.expression.getText() : undefined);
const KINDS = [...SOURCES, ...STEPS, ...COLLECTORS].map((k) => k.use);
/** The modules every kind passes through. */
const SHARED = ["common.ts", "config.ts", "digest.ts", "fields.ts", "graph.ts", "main.ts", "pull.ts", "work.ts"];

test("a function has at most 100 lines", () => {
  assert.deepEqual(found((node, file) => {
    if (!ts.isFunctionLike(node) || !("body" in node) || !node.body) return undefined;
    const line = (at: number) => file.getLineAndCharacterOfPosition(at).line;
    return line(node.end) - line(node.getStart()) + 1 > 100 ? (node.name?.getText() ?? "(unnamed)") : undefined;
  }), []);
});

test("only listed modules change files or start programs", () => {
  const effect = /^(fs\.(write|append|rm|mkdir|copy|cp|rename|unlink|truncate|utimes|mkdtemp|chmod|symlink|link)\w*|spawn(Sync)?|exec(File)?(Sync)?)$/;
  assert.deepEqual(found((node) => { const name = callee(node); return name && effect.test(name) ? name : undefined; }), [
    // The owners.
    "codex.ts: fs.mkdirSync", "codex.ts: fs.mkdtempSync", "codex.ts: fs.rmSync", "codex.ts: fs.writeFileSync", "codex.ts: spawn",
    "common.ts: fs.mkdirSync", "common.ts: fs.renameSync", "common.ts: fs.rmSync", "common.ts: fs.writeFileSync",
    // Known violations.
    "archive.ts: fs.copyFileSync", "archive.ts: fs.mkdirSync", "archive.ts: fs.rmSync", "archive.ts: spawnSync",
    "digest.ts: fs.rmSync",
    "indexer.ts: fs.rmSync", "indexer.ts: fs.utimesSync",
    "publish-web.ts: fs.copyFileSync", "publish-web.ts: fs.cpSync", "publish-web.ts: fs.mkdirSync", "publish-web.ts: fs.renameSync", "publish-web.ts: fs.rmSync",
  ].sort());
});

test("shared modules name no kind of source, step or collector", () => {
  const registered = new Set(["sources.ts", "steps.ts", "collect.ts"]);
  // The modules the registries list, by what they import at run time.
  const variables = KINDS.map((use) => use.replace(/-(\w)/g, (_, c: string) => c.toUpperCase()));
  const kinds = new Set([...registered].flatMap((name) => sources.get(name)!.statements.filter(ts.isImportDeclaration)
    .filter((i) => {
      const names = i.importClause?.namedBindings;
      return names && ts.isNamedImports(names) && names.elements.some((e) => variables.includes(e.name.text));
    })
    .map((i) => (i.moduleSpecifier as ts.StringLiteral).text)));
  assert.equal(kinds.size, KINDS.length, "the kinds' modules were found");
  assert.deepEqual(found((node, file) => {
    if (!SHARED.includes(file.fileName) || !ts.isStringLiteralLike(node)) return undefined;
    return KINDS.includes(node.text) || kinds.has(node.text) ? node.text : undefined;
  }), []);
});

test("numbers and defaults are in assets/defaults.json, not in code", () => {
  assert.deepEqual(found((node) => {
    if (ts.isVariableDeclaration(node) && node.parent.parent.parent.kind === ts.SyntaxKind.SourceFile && node.initializer
      && /^[\d_.]+( \* [\d_.]+)*$/.test(node.initializer.getText())) return node.name.getText();
    if (callee(node) === "optional") {
      const fallback = (node as ts.CallExpression).arguments[1]!.getText();
      // Null, an empty list and an empty text say that there is nothing.
      return /^(null|\[\]|""|defaultOf\(.*\))$/s.test(fallback) ? undefined : fallback;
    }
    return undefined;
  }), [
    // Not a setting: the time that marks a published file as in use.
    "indexer.ts: IN_USE",
  ]);
});

test("only the logging adapter and the command line write to the terminal", () => {
  assert.deepEqual(found((node) => (ts.isPropertyAccessExpression(node) && /^(console\.\w+|process\.(stdout|stderr))$/.test(node.getText()) ? node.getText() : undefined)),
    ["main.ts: console.log", "main.ts: process.stderr", "stderr-log.ts: process.stderr"]);
});

test("a log message is constant, with its values in fields", () => {
  assert.deepEqual(found((node) => {
    if (!/(^|\.)log\.(debug|info|warn|error)$/.test(callee(node) ?? "")) return undefined;
    const message = (node as ts.CallExpression).arguments[0]!;
    return ts.isStringLiteral(message) ? undefined : message.getText();
  }), []);
  const adapter = found((node) => (ts.isImportDeclaration(node) && /stderr-log/.test(node.moduleSpecifier.getText()) ? "stderr-log" : undefined));
  assert.deepEqual(adapter, ["config.ts: stderr-log", "main.ts: stderr-log"], "config reads its settings, main makes it");
});

test("no version changes unnoticed", () => {
  // Raising any of these needs the user's approval for that version
  // (AGENTS.md, "Versions and compatibility"). Only then change it here.
  const formats = [...read("shared/types.ts").matchAll(/^ {2}version: (\d+);/gm), ...read("tool/src/config.ts").matchAll(/^ {2}version: (\d+);/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(formats)], ["1"]);
  assert.match(read("contract/schema.json"), /"version": \{ "const": 1 \}/);
  const packages = (file: string) => { const p = JSON.parse(read(file)) as Record<string, object | undefined>; return { ...p.dependencies, ...p.devDependencies }; };
  assert.deepEqual(packages("tool/package.json"), {
    entities: "^6.0.0", htmlparser2: "^10.0.0", "@types/node": "^24.0.0", ajv: "^8.20.0", esbuild: "^0.25.0", typescript: "^5.9.0",
  });
  assert.deepEqual(packages("web/package.json"), {
    react: "^19.1.0", "react-dom": "^19.1.0", "@types/node": "^24.0.0", "@types/react": "^19.1.0", "@types/react-dom": "^19.1.0",
    "@vitejs/plugin-react": "^5.0.0", typescript: "^5.9.0", vite: "^7.1.0",
  });
  assert.deepEqual([...new Set(read("Dockerfile").match(/node:[\w.-]+/g))], ["node:24-alpine"]);
});
