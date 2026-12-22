# Ownership table

What to do, the owner to use, and what not to write instead. Add a row before
a second caller needs something that has none. No test checks this table yet.

| To do | Use | Not |
|---|---|---|
| Find a mounted directory | `dirs` in `tool/src/common.ts` | A literal container path |
| Load and validate the configuration | `loadConfig` in `tool/src/common.ts` | Reading `config.json` directly |
| Declare a setting | `SCHEMA` in `tool/src/common.ts` | A check in a command |
| Report an expected error | Throw `Failure` from `tool/src/common.ts` | `process.exit` in a command |
| Write a diagnostic | `log` in `tool/src/common.ts` | `console.*`, `process.stderr` |
| Read or write JSON and JSON Lines | `readJson`, `readJsonl`, `writeJson`, `writeJsonl` in `tool/src/common.ts` | `fs.writeFileSync` |
| Read or write the data repository | `tool/src/store.ts` | Paths built by a command |
| Ask codex something | `runCodex` in `tool/src/codex.ts` | Another `spawnSync("codex")` |
| Compare what a model wrote with the original | `fold` and `mostlyIn` in `tool/src/common.ts` | An exact comparison or another normaliser |
| Run git in the data repository | `git` in `tool/src/archive.ts` | Another `spawnSync("git")` |
| Define what readers of the published news get | `contract/` | A format described in a reader |
| Write or delete a published news file | `publish` and `sweep` in `tool/src/indexer.ts` | Writing under `data/channels/` elsewhere |
| Check published files against the contract | `contractProblems` in `tool/test/contract.ts` | A second validator |
| Define a data format | `shared/types.ts` | A second type in `tool` or `web` |
| Address and parse Yahoo charts | `shared/yahoo.ts` | A parser in `tool` or `web` |
