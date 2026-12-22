// How a part of the configuration says what it holds. A feature lists its
// fields with these; config.ts reads the file by the lists and knows none of them.

import { Failure } from "./failure.ts";

/** The names defined under each heading, such as every model's. */
export type Known = Record<string, string[]>;
/** Returns the value, or throws a Failure that says where it is wrong. */
export type Reader<T> = (where: string, value: unknown, known: Known) => T;
/** A field without a fallback is required. */
export interface Field<T> { read: Reader<T>; fallback?: T }
export type Fields<T> = { [K in keyof T]-?: Field<T[K]> };

export const required = <T>(read: Reader<T>): Field<T> => ({ read });
export const optional = <T>(read: Reader<T>, fallback: T): Field<T> => ({ read, fallback });

const wrong = (where: string, value: unknown, want: string) =>
  new Failure(`config: ${where} must be ${want}, not ${JSON.stringify(value)}`);

function test<T>(want: string, ok: (value: unknown) => boolean): Reader<T> {
  return (where, value) => {
    if (!ok(value)) throw wrong(where, value, want);
    return value as T;
  };
}

export const text = test<string>("a non-empty string", (v) => typeof v === "string" && v.trim() !== "");
export const flag = test<boolean>("true or false", (v) => typeof v === "boolean");
export const share = test<number>("a number from 0 to 1", (v) => typeof v === "number" && v >= 0 && v <= 1);
export const number = test<number>("a number", (v) => typeof v === "number");
export const whole = (least: number) =>
  test<number>(`a whole number, at least ${least}`, (v) => Number.isInteger(v) && (v as number) >= least);
export const matching = (pattern: RegExp, want: string) =>
  test<string>(want, (v) => typeof v === "string" && pattern.test(v));
export const oneOf = <T extends string>(...allowed: T[]) =>
  test<T>(`one of ${allowed.join(", ")}`, (v) => (allowed as unknown[]).includes(v));

/** A file in prompts/, never a path. */
const NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
export const name = matching(NAME, `a name like ${NAME.source}`);
export const fileName = matching(/^\w[\w.-]*\.md$/, "the name of a .md file in prompts/");

export function orNull<T>(read: Reader<T>): Reader<T | null> {
  return (where, value, known) => (value === null ? null : read(where, value, known));
}

export function listOf<T>(read: Reader<T>): Reader<T[]> {
  return (where, value, known) => {
    if (!Array.isArray(value)) throw wrong(where, value, "a list");
    return value.map((v, i) => read(`${where}[${i}]`, v, known));
  };
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Things by name, in no particular order. */
export function namesOf<T>(read: Reader<T>): Reader<Record<string, T>> {
  return (where, value, known) => {
    if (!isObject(value)) throw wrong(where, value, "an object");
    return Object.fromEntries(Object.entries(value).map(([name, v]) => [name, read(`${where}.${name}`, v, known)]));
  };
}

/** The name of something defined under another heading. */
export function reference(heading: string): Reader<string> {
  return (where, value, known) => {
    const names = known[heading] ?? [];
    if (typeof value !== "string" || !names.includes(value)) {
      throw new Failure(`config: ${where}: nothing in ${heading} is named ${JSON.stringify(value)}; have: ${names.join(", ") || "none"}`);
    }
    return value;
  };
}

/** Exactly these fields: an unknown one is an error, since a misspelt field
 * that was ignored would look like a setting that does not work. */
export function object<T extends object>(fields: Fields<T>): Reader<T> {
  return (where, value, known) => {
    if (!isObject(value)) throw wrong(where || "the file", value, "an object");
    const at = (key: string) => (where ? `${where}.${key}` : key);
    const extra = Object.keys(value).find((key) => !Object.hasOwn(fields, key));
    if (extra !== undefined) throw new Failure(`config: ${at(extra)} is not known; have: ${Object.keys(fields).join(", ")}`);
    return Object.fromEntries(Object.entries<Field<unknown>>(fields).map(([key, field]) => {
      if (Object.hasOwn(value, key)) return [key, field.read(at(key), value[key], known)];
      if (!("fallback" in field)) throw new Failure(`config: ${at(key)} is required`);
      return [key, field.fallback];
    })) as T;
  };
}

/** A part of the file that may be left out: its fields then have their defaults. */
export const section = <T extends object>(fields: Fields<T>): Field<T> =>
  ({ read: object(fields), fallback: object(fields)("", {}, {}) });

/** One of several kinds of a thing, which `use` chooses, with its own fields. */
export interface Kind<T extends object> { use: string; fields: Fields<T> }

export function kindOf<K extends Kind<object>>(kinds: readonly K[], use: string): K {
  return kinds.find((k) => k.use === use)!;
}

/** Reads a thing of any of the kinds: `use`, the fields all have, its own. */
export function anyOf<C extends object>(kinds: readonly Kind<object>[], common: Fields<C>): Reader<C & { use: string }> {
  return (where, value, known) => {
    if (!isObject(value)) throw wrong(where, value, "an object");
    const use = oneOf(...kinds.map((k) => k.use))(`${where}.use`, value.use, known);
    const { use: _use, ...rest } = value;
    return { use, ...object({ ...common, ...(kindOf(kinds, use).fields as object) } as Fields<C>)(where, rest, known) };
  };
}
