// Runs a pipeline: a graph without cycles, since a step takes only from steps
// listed before it (config.ts). A step starts when all it takes from is there,
// so steps that do not need each other run at the same time.

import type { StepRun } from "../../shared/types.ts";
import { Failure, sha256 } from "./common.ts";
import type { Config } from "./config.ts";
import { type Ask, type Context, type LeftOut, PULLED, type Step, kindOfStep } from "./steps.ts";
import { type Articles, type Draft, type Value, bodyOf, combine } from "./work.ts";

export interface Outcome {
  /** Null when no articles were left to write about. */
  draft: Draft | null;
  /** What the steps did, in their order. */
  runs: StepRun[];
  /** Which steps left an article out, by article. */
  left_out: Map<string, { by: string[]; same_as?: string }>;
}

const size = (value: Value) => (value.kind === "articles" ? value.items.length : Object.keys(bodyOf(value).articles).length);

/** The settings of a step and of the model it names, as they are recorded. */
function settingsOf(config: Config, { enabled: _enabled, ...step }: Step & { model?: string }) {
  return { ...step, ...(step.model === undefined ? {} : config.models[step.model]) };
}

/** `context.ask` is told which step asks. `written` hears of the digest as soon
 * as there is one, before anything revises it. */
export async function runGraph(
  steps: Step[], start: Articles, context: Omit<Context, "ask" | "prompt"> & { prompts: Map<string, string>; ask: (step: Step) => Ask }, written: (draft: Draft, so_far: Outcome) => void,
): Promise<Outcome> {
  const inTurn = limiter(context.config.parallel);
  const order = new Map(start.items.map((item, n) => [item.article.article, n]));
  const values = new Map<string, Promise<Value | null>>([[PULLED, Promise.resolve(start.items.length ? start : null)]]);
  const runs = new Map<string, StepRun>();
  const lost = new Map<string, LeftOut[]>();
  const outcome = (draft: Draft | null): Outcome => {
    const left_out: Outcome["left_out"] = new Map();
    for (const { id } of steps) {
      for (const { article, same_as } of lost.get(id) ?? []) {
        const seen = left_out.get(article);
        left_out.set(article, { by: [...(seen?.by ?? []), id], same_as: seen?.same_as ?? same_as });
      }
    }
    return { draft, runs: steps.flatMap((s) => runs.get(s.id) ?? []), left_out };
  };

  const run = async (step: Step): Promise<Value | null> => {
    const got = (await Promise.all(step.from.map((id) => values.get(id)!))).filter((v) => v !== null);
    if (!got.length) return null;
    const input = combine(got, order), kind = kindOfStep(step);
    let value = input, status: StepRun["status"] = "done", prompt_sha256: string | undefined;
    const log = context.log.with({ step: step.id });
    // Waiting for a turn is not the step's time.
    let began = Date.now();
    const ask: Ask = (model, prompt, ...rest) => {
      prompt_sha256 = sha256(prompt);
      const asked = Date.now();
      return inTurn(() => {
        began += Date.now() - asked;
        return context.ask(step)(model, prompt, ...rest);
      });
    };
    try {
      const result = await kind.run(step, input, { ...context, prompt: context.prompts.get(step.id) ?? "", ask, log });
      value = result.value;
      lost.set(step.id, result.left_out ?? []);
    } catch (e) {
      if (!(e instanceof Failure) || !kind.optional) throw e;
      status = "failed";
      log.warn("step failed, going on without it", { error: e.message });
    }
    runs.set(step.id, {
      ...settingsOf(context.config, step), prompt_sha256, status, seconds: Math.round((Date.now() - began) / 1000), articles: size(value),
    });
    if (value.kind === "digest" && input.kind === "articles") written(value, outcome(value));
    // Nothing left is not passed on: no later step has anything to do.
    return value.kind === "articles" && !value.items.length ? null : value;
  };

  for (const step of steps) values.set(step.id, run(step));
  const taken = new Set(steps.flatMap((s) => s.from));
  const all = await Promise.all(steps.map((s) => values.get(s.id)!));
  const ends = all.filter((v, n) => v?.kind === "digest" && !taken.has(steps[n]!.id)) as Draft[];
  return outcome(ends.length ? combine(ends, order) as Draft : null);
}

/** Lets only so many run at a time; the others wait their turn. */
export function limiter(most: number): <T>(task: () => Promise<T>) => Promise<T> {
  let free = most;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (free > 0) free--;
    else await new Promise<void>((go) => waiting.push(go));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) next(); else free++;
    }
  };
}
