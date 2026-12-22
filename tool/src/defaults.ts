// The numbers and defaults the program comes with: assets/defaults.json, read
// when it starts. Those a configuration can set are fields of their kind.

import path from "node:path";
import { ASSETS } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readJson } from "./files.ts";

const all = readJson<Record<string, Record<string, unknown>>>(path.join(ASSETS, "defaults.json")) ?? {};

export function defaultOf<T>(part: string, name: string): T {
  const value = all[part]?.[name];
  if (value === undefined) throw new Failure(`${ASSETS}/defaults.json has no ${part}.${name}`);
  return value as T;
}
