// digest: turn a channel's pulled articles into a digest, by the steps of its
// pipeline (steps.ts).
//
// Reads spool/<channel>.articles.jsonl, spool/<channel>.window.json and what
// the steps need of the data repository, and writes:
//
//     spool/<channel>.json         the digest (DESIGN 5.2)
//     spool/<channel>.pulled.jsonl  every pulled article's metadata and status (5.4)
//     spool/prompts/<sha256>.md    every prompt that was sent
//     spool/weather.json           the day's weather, unless the day has it (5.3)
//     spool/markets.json           the day's rates and quotes, likewise
//     spool/<channel>.<step>.codex-failure.txt  the end of codex's output, only when it failed

import fs from "node:fs";
import path from "node:path";
import type { Digest, PulledArticle } from "../../shared/types.ts";
import { runCodex } from "./codex.ts";
import { collect } from "./collect.ts";
import { dirs, VERSION } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readJson, readJsonl, writeAtomic, writeJson, writeJsonl } from "./files.ts";
import { sha256 } from "./text.ts";
import { type Moment, now } from "./time.ts";
import { type Channel, type Config, channelOrFail, sourceKey, stepsOf } from "./config.ts";
import { type Outcome, runGraph } from "./graph.ts";
import type { Logger } from "./logger.ts";
import type { Spooled, SpooledWindow } from "./spool.ts";
import { promptsOf } from "./steps.ts";
import { bodyOf, size } from "./work.ts";

/** What became of each pulled article, without its text, as the data
 * repository keeps it. */
function outcomes(pulled: Spooled[], { draft, left_out }: Outcome): PulledArticle[] {
  return pulled.map(({ text: _text, status, ...a }) => {
    if (status === "skipped") return { ...a, status };
    if (draft && a.article in draft.written.articles) return { ...a, status: "selected" };
    return { ...a, status: "dropped", ...left_out.get(a.article) };
  });
}

/** Whether a file keeps what codex said before it failed, one for each step. */
const failures = (id: string) => (name: string) => name.startsWith(`${id}.`) && name.endsWith(".codex-failure.txt");
const spool = (name: string) => path.join(dirs.spool, name);

/** Saves the digest, and what became of the articles. */
function save(channel: Channel, moment: Moment, span: SpooledWindow, pulled: Spooled[], outcome: Outcome): void {
  writeJsonl(spool(`${channel.id}.pulled.jsonl`), outcomes(pulled, outcome));
  const { draft, runs } = outcome;
  if (!draft) return;
  const body = bodyOf(draft);
  writeJson(spool(`${channel.id}.json`), {
    version: 1,
    user: channel.id,
    date: moment.date,
    generated_at: moment.iso,
    run: { tool: VERSION, pipeline: channel.pipeline, steps: runs, window: { from: span.from, to: span.to } },
    stats: { pulled: span.pulled, skipped: span.skipped, sent: size(draft.source), selected: size(draft) },
    ...body,
    corrections: draft.corrections,
  } satisfies Digest);
}

export async function run(log: Logger, config: Config, id: string): Promise<void> {
  const channel = channelOrFail(config, id);
  const moment = now(config.timezone);
  const steps = stepsOf(config, channel);
  const prompts = promptsOf(steps, channel);
  const span = readJson<SpooledWindow>(spool(`${id}.window.json`));
  if (!span) throw new Failure(`no pull for ${id} in ${dirs.spool}; run pull first`);
  // pull was another call: the configuration may have changed since.
  if (span.source !== sourceKey(config, channel)) log.warn("source changed after pull; run pull again to use the change");
  const pulled = readJsonl<Spooled>(spool(`${id}.articles.jsonl`));

  await collect(log, config.collect, moment);
  const stale = fs.readdirSync(dirs.spool).filter(failures(id));
  for (const name of [`${id}.json`, `${id}.pulled.jsonl`, ...stale]) fs.rmSync(spool(name), { force: true });
  const outcome = await runGraph(
    steps,
    { kind: "articles", items: pulled.filter((a) => a.status === "sent").map((article) => ({ article, feeds: 1 })), reported: [] },
    {
      config, channel, date: moment.date, prompts, log,
      ask: (step) => (model, prompt, input, schema) => {
        writeAtomic(spool(`prompts/${sha256(prompt)}.md`), prompt);
        return runCodex(log.with({ step: step.id }), prompt, input, schema, model, spool(`${id}.${step.id}.codex-failure.txt`));
      },
    },
    // Saved before the steps that revise it: a run stopped during them keeps it.
    (_draft, so_far) => save(channel, moment, span, pulled, so_far),
  );
  // Nothing to read is an answer, not an error. What did arrive, skipped or
  // already reported, is still recorded.
  if (outcome.draft || pulled.length) save(channel, moment, span, pulled, outcome);
  if (!outcome.draft) return log.info("no articles to digest");
  log.info("digest written", { selected: size(outcome.draft), articles: size(outcome.draft.source) });
}
