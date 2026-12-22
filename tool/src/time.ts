// Durations, and moments in a time zone.

import { Failure } from "./failure.ts";

/** `24h`, `7d`, `90m` or `30s` as milliseconds. */
export function duration(value: string): number {
  const m = /^(\d+)([smhd])$/.exec(value);
  if (!m) throw new Failure(`not a duration: ${JSON.stringify(value)} (use e.g. 24h, 7d, 90m)`);
  const unit = { s: 1, m: 60, h: 3600, d: 86400 }[m[2] as "s" | "m" | "h" | "d"];
  return Number(m[1]) * unit * 1000;
}

/** A moment seen in a time zone: its local date and ISO time with offset. */
export interface Moment { ms: number; date: string; iso: string }

export function zoned(ms: number, timezone: string): Moment {
  ms = Math.floor(ms / 1000) * 1000;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(ms).map((p) => [p.type, p.value]),
  );
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  const offset = Math.round((Date.parse(`${date}T${time}Z`) - ms) / 60000);
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return { ms, date, iso: `${date}T${time}${sign}${hh}:${mm}` };
}

export const now = (timezone: string): Moment => zoned(Date.now(), timezone);
