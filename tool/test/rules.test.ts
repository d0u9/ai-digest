// Guards for rules in AGENTS.md; its section "Guards" lists them by name. A
// list of known violations here may only get shorter: what is on it and no
// longer found fails too.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { COLLECTORS } from "../src/collect.ts";
import { PARTS } from "../src/parts.ts";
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
const SHARED = [
  "article.ts", "config.ts", "digest.ts", "environment.ts", "failure.ts", "fields.ts", "files.ts", "graph.ts", "main.ts", "pull.ts", "spool.ts", "text.ts",
  "time.ts", "work.ts",
];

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
    "files.ts: fs.mkdirSync", "files.ts: fs.renameSync", "files.ts: fs.rmSync", "files.ts: fs.writeFileSync",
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
  assert.deepEqual(found((node, file) => (file.fileName === "config.ts" && ts.isIdentifier(node) && node.text in PARTS ? node.text : undefined)), [], "nor a feature's part");
});

test("the graph asks a value nothing by its kind", () => {
  assert.deepEqual(found((node, file) => (["config.ts", "digest.ts", "graph.ts"].includes(file.fileName)
    && ts.isPropertyAccessExpression(node) && node.name.text === "kind" ? node.getText() : undefined)), []);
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
  assert.deepEqual(adapter, ["main.ts: stderr-log", "parts.ts: stderr-log"], "parts lists its settings, main makes it");
});

test("no two modules have the same function body or record shape", () => {
  const seen = new Map<string, Set<string>>();
  const note = (key: string, where: string) => { seen.set(key, (seen.get(key) ?? new Set()).add(where)); };
  const files = [...sources, ...["types.ts", "yahoo.ts"].map((name) =>
    [`shared/${name}`, ts.createSourceFile(name, read(`shared/${name}`), ts.ScriptTarget.Latest, true)] as const)];
  const printer = ts.createPrinter({ removeComments: true });
  for (const [name, file] of files) {
    const plain = (node: ts.Node) => printer.printNode(ts.EmitHint.Unspecified, node, file).replace(/\s+/g, " ");
    const walk = (node: ts.Node) => {
      if ((ts.isInterfaceDeclaration(node) || ts.isTypeLiteralNode(node)) && node.members.length > 1) note(node.members.map(plain).sort().join(" "), name);
      if (ts.isFunctionLike(node) && "body" in node && node.body && plain(node.body).length > 60) note(plain(node.body), name);
      ts.forEachChild(node, walk);
    };
    walk(file);
  }
  assert.deepEqual([...seen.values()].filter((at) => at.size > 1).map((at) => [...at].sort().join(" = ")).sort(), []);
});

test("no absolute path is in code but the mounts' defaults", () => {
  assert.deepEqual(found((node) => (ts.isStringLiteralLike(node) && /^\/[a-z][\w./-]*$/.test(node.text) ? node.text : undefined)), [
    // The mounts, each of which an environment variable moves.
    "environment.ts: /app/web", "environment.ts: /config", "environment.ts: /data", "environment.ts: /secrets", "environment.ts: /spool", "environment.ts: /web",
    // Paths of a service's address, not of a file.
    "freshrss.ts: /accounts/ClientLogin", "freshrss.ts: /api/greader.php",
  ]);
});

test("no text of a prompt is in code", () => {
  const asks = ["check.ts", "prompt.ts", "sift.ts", "write.ts"];
  assert.deepEqual(found((node, file) => {
    if (!asks.includes(file.fileName) || !(ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) || ts.isImportDeclaration(node.parent)) return undefined;
    // What a person reads in an error or a log is not a prompt.
    for (let up = node.parent; up; up = up.parent) if (ts.isNewExpression(up) || /^log\./.test(callee(up) ?? "")) return undefined;
    return /[a-z]+ [a-z]+ [a-z]+/i.test(node.getText()) ? node.getText().slice(0, 60) : undefined;
  }), []);
});

/** The modules of tool/src from the bottom up. One imports only from a layer
 * below its own, so no two import each other, directly or through others. */
const LAYERS = [
  ["failure.ts", "environment.ts", "text.ts", "logger.ts", "spool.ts"],
  ["article.ts", "files.ts", "time.ts"],
  ["defaults.ts"],
  ["fields.ts", "store.ts"],
  ["codex.ts", "prompt.ts", "stderr-log.ts", "work.ts"],
  // The kinds, then the registries that list them.
  ["check.ts", "freshrss.ts", "markets.ts", "reported.ts", "sift.ts", "weather.ts", "write.ts"],
  ["collect.ts", "sources.ts", "steps.ts"],
  ["archive.ts"],
  ["parts.ts"],
  ["config.ts"],
  ["graph.ts"],
  ["digest.ts", "indexer.ts", "notify.ts", "publish-web.ts", "pull.ts"],
  ["main.ts"],
];

/** What each module imports, as `module: imported`; types only if asked for. */
const imports = (types: boolean) => found((node) => (ts.isImportDeclaration(node) && (types || !node.importClause?.isTypeOnly)
  ? (node.moduleSpecifier as ts.StringLiteral).text : undefined));
const upwards = (types: boolean) => {
  const layer = new Map(LAYERS.flatMap((names, n) => names.map((name) => [name, n] as const)));
  return imports(types).filter((i) => {
    const [from, to] = i.split(": ./");
    return to !== undefined && layer.get(to)! >= layer.get(from!)!;
  });
};

test("modules import only downwards", () => {
  assert.deepEqual(LAYERS.flat().sort(), [...sources.keys()], "every module has one layer");
  assert.deepEqual(upwards(false), []);
  // Types only: a kind implements the interface its registry declares, and
  // the configuration is made of what those that get it declare.
  assert.deepEqual(upwards(true), [
    "archive.ts: ./config.ts", "check.ts: ./steps.ts", "freshrss.ts: ./sources.ts", "markets.ts: ./collect.ts", "reported.ts: ./steps.ts",
    "sift.ts: ./steps.ts", "steps.ts: ./config.ts", "weather.ts: ./collect.ts", "write.ts: ./steps.ts",
  ]);
  assert.deepEqual(imports(true).filter((i) => /web\//.test(i)), []);
  for (const name of ["types.ts", "yahoo.ts"]) assert.doesNotMatch(read(`shared/${name}`), /from "\.\.\/(tool|web)/);
  for (const name of fs.readdirSync(path.join(repo, "web/src"))) assert.doesNotMatch(read(`web/src/${name}`), /from "[./]*tool\//, name);
});

test("only listed files have text in another script than Latin", () => {
  const files = ["AGENTS.md", "DESIGN.md", "Dockerfile", "OWNERSHIP.md", "README.md", ...["contract", "shared", "tool", "web"].flatMap((dir) =>
    fs.readdirSync(path.join(repo, dir), { recursive: true, encoding: "utf8" }).map((name) => path.posix.join(dir, name)))];
  const other = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Cyrillic}\p{Script=Arabic}]/u;
  assert.deepEqual(files.filter((name) => !/node_modules|\/dist\/|fixtures\/data|^tool\/test\//.test(name) && /\.(ts|tsx|md|json|css|html|js)$|file$/.test(name)
    && fs.statSync(path.join(repo, name)).isFile() && other.test(read(name))).sort(), [
    "DESIGN.md", "web/index.html", "web/src/data.ts", "web/src/home.tsx", "web/src/main.tsx", "web/src/markets.tsx", "web/src/pages.tsx", "web/src/style.css",
    "web/src/timeline.tsx", "web/src/today.tsx", "web/src/ui.tsx", "web/src/weather.tsx",
  ]);
});

test("every owner in OWNERSHIP.md exists", () => {
  const rows = read("OWNERSHIP.md").split("\n").filter((row) => /^\| (?!To do)[A-Z]/.test(row)).map((row) => row.split("|")[2]!);
  assert.ok(rows.length > 10);
  const code = [...fs.readdirSync(src).map((name) => `tool/src/${name}`), "tool/test/contract.ts"].map(read).join("\n");
  for (const owner of rows) {
    for (const [, file] of owner.matchAll(/`((?:tool|shared|contract)\/[\w./-]*)`/g)) assert.ok(fs.existsSync(path.join(repo, file!)), file);
    for (const [, name] of owner.matchAll(/`([A-Za-z]+)`/g)) assert.match(code, new RegExp(`(function\\*?|const|interface|type|class) ${name}\\b`), name);
  }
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

test("AGENTS.md lists every guard, and no other", () => {
  const section = /^### Guards$([^]*?)^### /m.exec(read("AGENTS.md"))?.[1] ?? "";
  const listed = [...section.matchAll(/^- "([^"]+)"/gm)].map((m) => m[1]!.replace(/\s+/g, " "));
  const tests = [...fs.readFileSync(import.meta.filename, "utf8").matchAll(/^test\("([^"]+)"/gm)].map((m) => m[1]!);
  assert.deepEqual(listed.sort(), tests.sort());
});
