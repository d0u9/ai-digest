// The configuration: one file, config.json, for every command.
//
// A day's run is several calls of ai-digest, each in its own container. Each
// reads the whole file and checks it the same way, so a mistake stops the
// first call and not the third; each then uses only its own part. Which part
// is whose follows from the kinds, not from the file (DESIGN 6).

import path from "node:path";
import { Failure, NAME, type Moment, dirs, readJson, sha256, zoned } from "./common.ts";
import { COLLECTORS } from "./collect.ts";
import { type Model, modelFields } from "./codex.ts";
import { defaultOf } from "./defaults.ts";
import {
  type Fields, type Known, anyOf, fileName, flag, isObject, listOf, matching, namesOf, object, optional, reference, required, section, text, whole,
} from "./fields.ts";
import { SOURCES, type Source, sourceFields } from "./sources.ts";
import { type LogSettings, logSettings } from "./stderr-log.ts";
import { PULLED, STEPS, type Step, kindOfStep } from "./steps.ts";

/** A series of digests: what it reads, how it is made, what its reader wants. */
export interface Channel {
  id: string;
  title: string;
  /** The source it reads, by name, and what the source needs to know of it. */
  source: { name: string } & Record<string, unknown>;
  pipeline: string;
  /** The digest's fixed sections, in order; none lets the model choose. */
  sections: string[];
  /** Files in prompts/: what the reader cares about. A later one wins. */
  instructions: string[];
}

export interface Config {
  version: 1;
  timezone: string;
  /** How many questions to codex may be open at once. */
  parallel: number;
  models: Record<string, Model>;
  sources: Record<string, Source>;
  pipelines: Record<string, Step[]>;
  channels: Channel[];
  collect: { use: string }[];
  archive: { branch: string };
  log: LogSettings;
}

const timezone = (where: string, value: unknown): string => {
  try {
    if (typeof value === "string") return new Intl.DateTimeFormat("en", { timeZone: value }) && value;
  } catch { /* reported below, like any other wrong value */ }
  throw new Failure(`config: ${where}: ${JSON.stringify(value)} is not a time zone`);
};

/** The day's weather and markets sit beside each channel's <id>.json. */
const RESERVED = COLLECTORS.map((c) => path.basename(c.file, ".json"));
const name = matching(NAME, `a name like ${NAME.source}`);

const channelFields: Fields<Channel> = {
  id: required(name),
  // Empty stands for the id until the channel is read.
  title: optional(text, ""),
  source: required((where, value, known) => {
    const source = reference("sources")(`${where}.name`, isObject(value) ? value.name : undefined, known);
    const { name: _name, ...own } = value as Record<string, unknown>;
    return { name: source, ...object((SOURCES.find((s) => s.use === known[`source ${source}`]?.[0])?.channel ?? {}) as Fields<Record<string, unknown>>)(where, own, known) };
  }),
  pipeline: required(reference("pipelines")),
  sections: optional(listOf(text), []),
  instructions: required(listOf(fileName)),
};

const fields: Fields<Config> = {
  version: required((where, value) => {
    if (value !== 1) throw new Failure(`config: ${where} ${JSON.stringify(value)} is not supported; this program reads version 1`);
    return 1;
  }),
  timezone: optional(timezone, defaultOf("config", "timezone")),
  parallel: optional(whole(1), defaultOf("config", "parallel")),
  sources: required(namesOf(anyOf(SOURCES, sourceFields))),
  models: required(namesOf(object(modelFields))),
  pipelines: required(namesOf(listOf(anyOf(STEPS, { id: required(name), from: optional(listOf(name), []), enabled: optional(flag, defaultOf("config", "enabled")) })))),
  channels: required(listOf(object(channelFields))),
  collect: optional(listOf(anyOf<object>(COLLECTORS, {})), []),
  archive: section({ branch: optional(text, defaultOf("archive", "branch")) }),
  log: section(logSettings),
};

/** What the file defines by name, for references to it. */
function namesIn(raw: Record<string, unknown>): Known {
  const keys = (value: unknown) => (isObject(value) ? Object.keys(value) : []);
  const known: Known = Object.fromEntries(["models", "sources", "pipelines"].map((h) => [h, keys(raw[h])]));
  // What a channel says of its source depends on the source's kind.
  for (const [source, value] of Object.entries(isObject(raw.sources) ? raw.sources : {})) {
    known[`source ${source}`] = [String((value as Record<string, unknown> | null)?.use)];
  }
  return known;
}

function unique(where: string, values: string[]): void {
  const twice = values.find((v, i) => values.indexOf(v) !== i);
  if (twice !== undefined) throw new Failure(`config: ${where}: ${JSON.stringify(twice)} is there twice`);
}

/** A channel's steps that are not switched off. What takes from one that is,
 * takes from what that one would have. */
export function stepsOf(config: Config, channel: Channel): Step[] {
  return enabled(config.pipelines[channel.pipeline]!);
}

function enabled(steps: Step[]): Step[] {
  const off = new Map<string, string[]>();
  const through = (from: string[]) => [...new Set(from.flatMap((id) => off.get(id) ?? [id]))];
  return steps.flatMap((step) => {
    const from = through(step.from);
    if (step.enabled) return [{ ...step, from }];
    off.set(step.id, from);
    return [];
  });
}

/** A pipeline with every `from` filled in, the step before being the default,
 * after checking that it makes one digest and wastes nothing. A step takes
 * only from earlier ones, so there can be no cycle. */
function linked(where: string, given: Step[]): Step[] {
  unique(where, given.map((s) => s.id));
  if (given.some((s) => s.id === PULLED)) throw new Failure(`config: ${where}: ${PULLED} is where the articles come in and cannot be a step's id`);
  const steps = given.map((s, n) => ({ ...s, from: s.from.length ? s.from : [given[n - 1]?.id ?? PULLED] }));
  steps.forEach((s, n) => {
    const earlier = [PULLED, ...steps.slice(0, n).map((e) => e.id)];
    const unknown = s.from.find((id) => !earlier.includes(id));
    if (unknown !== undefined) throw new Failure(`config: ${where}[${n}].from: no earlier step is named ${JSON.stringify(unknown)}; have: ${earlier.join(", ")}`);
  });
  const used = enabled(steps);
  const writers = used.filter((s) => kindOfStep(s).takes !== kindOfStep(s).gives);
  if (writers.length !== 1) throw new Failure(`config: ${where} must have exactly one step that writes the digest and is not switched off, not ${writers.length}`);
  const gives = new Map([[PULLED, "articles"], ...used.map((s) => [s.id, kindOfStep(s).gives] as const)]);
  for (const s of used) {
    const { takes } = kindOfStep(s);
    const wrong = s.from.find((id) => gives.get(id) !== takes);
    if (wrong !== undefined) throw new Failure(`config: ${where}: ${s.id} (${s.use}) takes ${takes}, but ${wrong} gives ${gives.get(wrong)}`);
  }
  const taken = new Set(used.flatMap((s) => s.from));
  const idle = used.find((s) => gives.get(s.id) === "articles" && !taken.has(s.id));
  if (idle) throw new Failure(`config: ${where}: nothing takes the articles of ${idle.id}`);
  return steps;
}

export function loadConfig(directory = dirs.config): Config {
  const file = path.join(directory, "config.json");
  const raw = readJson<unknown>(file);
  if (raw === null) throw new Failure(`${file} not found; mount the configuration at ${directory}`);
  const config = object(fields)("", raw, namesIn(raw as Record<string, unknown>));
  if (!config.channels.length) throw new Failure("config: channels must list at least one channel");
  unique("channels", config.channels.map((c) => c.id));
  unique("collect", config.collect.map((c) => c.use));
  const reserved = config.channels.find((c) => RESERVED.includes(c.id));
  if (reserved) throw new Failure(`config: channels: ${reserved.id} cannot be an id`);
  const pipelines = Object.fromEntries(Object.entries(config.pipelines).map(([name, steps]) => [name, linked(`pipelines.${name}`, steps)]));
  return { ...config, pipelines, channels: config.channels.map((c) => ({ ...c, title: c.title || c.id })) };
}

export function channelOrFail(config: Config, id: string): Channel {
  const channel = config.channels.find((c) => c.id === id);
  if (!channel) throw new Failure(`${JSON.stringify(id)} is not a channel; have: ${config.channels.map((c) => c.id).join(", ")}`);
  return channel;
}

/** Changes with anything that decides which articles `pull` leaves: digest,
 * a later call, compares it with what pull saw. */
export function sourceKey(config: Config, channel: Channel): string {
  return sha256(JSON.stringify([config.sources[channel.source.name], channel.source]));
}

/** Configured channels first, in their order; any other after. */
export function ordered(config: Config, ids: Iterable<string>): string[] {
  const order = config.channels.map((c) => c.id);
  const rank = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return [...new Set(ids)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

export function now(config: Config): Moment {
  return zoned(Date.now(), config.timezone);
}

/** Checks also what only some calls need, such as the prompts, and returns
 * the configuration with every default filled in. */
export function checkedConfig(): Config {
  const config = loadConfig();
  for (const channel of config.channels) {
    for (const step of stepsOf(config, channel)) kindOfStep(step).prepare?.(step as never, { config, channel });
  }
  return config;
}
