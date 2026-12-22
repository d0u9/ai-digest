// The steps a pipeline is made of. Each kind is one file and one entry in
// STEPS; graph.ts runs whatever a pipeline lists and knows none of them.

import { check } from "./check.ts";
import type { Model } from "./codex.ts";
import type { Channel, Config } from "./config.ts";
import { type Kind, kindOf } from "./fields.ts";
import type { Logger } from "./logger.ts";
import { dropReported } from "./reported.ts";
import { sift } from "./sift.ts";
import type { Value } from "./work.ts";
import { write } from "./write.ts";

/** Asks a model one question. */
export type Ask = <T>(model: Model, prompt: string, input: string, schema: unknown) => Promise<T>;

/** What a step may use besides its settings and what it gets. */
export interface Context {
  config: Config;
  channel: Channel;
  /** The date the digest is for. */
  date: string;
  ask: Ask;
  /** Says which channel and step. */
  log: Logger;
}

/** An article a step did not pass on, and the one it repeats, if it does. */
export interface LeftOut { article: string; same_as?: string }

export interface Result<O extends Value> { value: O; left_out?: LeftOut[] }

export interface StepKind<T extends object, I extends Value, O extends Value> extends Kind<T> {
  takes: I["kind"];
  gives: O["kind"];
  /** What a failure means: true, that the step passes on what it got; false,
   * that there is no digest. */
  optional: boolean;
  /** Throws a Failure for what would only fail later, such as a missing file. */
  prepare?(settings: T, context: Pick<Context, "config" | "channel">): void;
  run(settings: T, input: I, context: Context): Promise<Result<O>>;
}

/** A step as the configuration has it, with its kind's settings beside these. */
export interface Step {
  id: string;
  use: string;
  /** The steps it takes from, or PULLED; the configuration may leave it out. */
  from: string[];
  enabled: boolean;
}

/** Where the articles pull left enter the graph. */
export const PULLED = "pulled";

export const STEPS = [dropReported, sift, write, check] as unknown as readonly StepKind<object, Value, Value>[];
export const kindOfStep = (step: Step): StepKind<object, Value, Value> => kindOf(STEPS, step.use);
