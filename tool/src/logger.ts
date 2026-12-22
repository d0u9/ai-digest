// What the program logs through. Every function that logs is given a Logger;
// main makes the one there is (stderr-log.ts), by the configuration.

/** error: what was asked for was not done. warn: it goes on with less than it
 * should have. info: what was done. debug: detail for finding a fault. */
export const LEVELS = ["debug", "info", "warn", "error"] as const;
export type Level = typeof LEVELS[number];

/** Never article text, a prompt or a secret. */
export type LogFields = Record<string, string | number | undefined>;

/** The message is constant; what varies goes in the fields. */
export type Logger = Record<Level, (message: string, fields?: LogFields) => void> & {
  /** One that adds these fields to every record. */
  with(fields: LogFields): Logger;
};
