# Ownership table

What to do, the owner to use, and what not to write instead. Add a row before
a second caller needs something that has none. "every owner in OWNERSHIP.md
exists" in `tool/test/rules.test.ts` checks the middle column.

| To do | Use | Not |
|---|---|---|
| Find a mounted directory | `dirs` in `tool/src/environment.ts` | A literal container path |
| Load and validate the configuration | `loadConfig` in `tool/src/config.ts` | Reading `config.json` directly |
| Declare a setting | `Fields` of its kind, with the readers in `tool/src/fields.ts` | A check in `config.ts` or in a command |
| Add a kind of source, step or collector, or a feature's part of the file | An entry in `SOURCES`, `STEPS`, `COLLECTORS` or `PARTS` | A `switch` on `use` |
| Report an expected error | Throw `Failure` from `tool/src/failure.ts` | `process.exit` in a command |
| Write a diagnostic | The `Logger` a function is given (`tool/src/logger.ts`) | `console.*`, `process.stderr`, values in the message |
| Set a default, limit or time-out | `tool/assets/defaults.json`, read with `defaultOf` in `tool/src/defaults.ts` | A number in code |
| Read or write JSON and JSON Lines | `readJson`, `readJsonl`, `writeJson`, `writeJsonl` in `tool/src/files.ts` | `fs.writeFileSync` |
| Read or write the data repository | `tool/src/store.ts` | Paths built by a command |
| Ask codex something | `runCodex` in `tool/src/codex.ts` | Another `spawnSync("codex")` |
| Run steps, or limit how many questions are open | `runGraph` and `limiter` in `tool/src/graph.ts` | A loop over steps in a command |
| Count the articles of a value, or make one of several | `size` and `combine` in `tool/src/work.ts` | A test of its `kind` |
| Read or change a digest's texts | `mapTexts` and `bodyOf` in `tool/src/work.ts` | A walk over sections and items |
| Make a prompt | `promptOf` and `phrase` in `tool/src/prompt.ts`; texts in `tool/assets/` | Text joined in a step |
| Tell which article an answer means | `named` in `tool/src/prompt.ts` | `articles[ref]` alone |
| Compare what a model wrote with the original | `fold` and `mostlyIn` in `tool/src/text.ts` | An exact comparison or another normaliser |
| Run git in the data repository | `git` in `tool/src/archive.ts` | Another `spawnSync("git")` |
| Define what readers of the published news get | `contract/` | A format described in a reader |
| Write or delete a published news file | `publish` and `sweep` in `tool/src/indexer.ts` | Writing under `data/channels/` elsewhere |
| Check published files against the contract | `contractProblems` in `tool/test/contract.ts` | A second validator |
| Define a data format | `shared/types.ts` | A second type in `tool` or `web` |
| Address and parse Yahoo charts | `shared/yahoo.ts` | A parser in `tool` or `web` |
