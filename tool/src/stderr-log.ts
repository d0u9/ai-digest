// The one implementation of Logger: a line for each record on standard error,
// which the container's runtime collects.

import { defaultOf } from "./defaults.ts";
import { type Fields, oneOf, optional } from "./fields.ts";
import { LEVELS, type Level, type LogFields, type Logger } from "./logger.ts";

export interface LogSettings { level: Level; format: "text" | "json" }

export const logSettings: Fields<LogSettings> = {
  level: optional(oneOf(...LEVELS), defaultOf("log", "level")),
  format: optional(oneOf("text", "json"), defaultOf("log", "format")),
};

/** `alice` as it is, anything with a space or a quotation mark in it quoted. */
const shown = (value: string | number) => (/^[^\s"=]+$/.test(String(value)) ? String(value) : JSON.stringify(value));

export function stderrLogger(settings: LogSettings, own: LogFields = {}): Logger {
  const record = (level: Level) => (message: string, fields: LogFields = {}) => {
    if (LEVELS.indexOf(level) < LEVELS.indexOf(settings.level)) return;
    const all = Object.entries({ ...own, ...fields }).filter((f): f is [string, string | number] => f[1] !== undefined);
    process.stderr.write(settings.format === "json"
      ? JSON.stringify({ time: new Date().toISOString(), level, message, ...Object.fromEntries(all) }) + "\n"
      : `${level}: ${message}${all.map(([name, value]) => ` ${name}=${shown(value)}`).join("")}\n`);
  };
  return {
    debug: record("debug"), info: record("info"), warn: record("warn"), error: record("error"),
    with: (fields) => stderrLogger(settings, { ...own, ...fields }),
  };
}
