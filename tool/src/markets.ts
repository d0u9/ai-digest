// The day's exchange rates and quotes (DESIGN 5.3), fetched once when the
// day's first digest runs, like the weather:
//
//   - rates from Frankfurter (the European Central Bank's reference rates,
//     working days only), keyless;
//   - quotes from Yahoo Finance's chart endpoint, keyless.
//
// Like the weather this is decoration: an item that cannot be had is left
// out, and a failure never stops the digest.

import type { Markets, MarketsConfig } from "../../shared/types.ts";
import { type YahooChart, chartPath, readChart } from "../../shared/yahoo.ts";
import type { Collector } from "./collect.ts";
import type { Moment } from "./time.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";
import { listOf, matching, object, optional, required, text } from "./fields.ts";
import { readMarkets } from "./store.ts";


async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(defaultOf("markets", "timeout_ms")) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json() as T;
}

function daysBefore(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

interface FrankfurterSeries { rates: Record<string, Record<string, number>> }

async function fetchRates(rates: MarketsConfig["rates"], moment: Moment, log: Logger): Promise<Markets["rates"]> {
  const out: Markets["rates"] = [];
  // One request per base currency, for all of its quotes.
  const bases = [...new Set(rates.map((r) => r.base))];
  // The newest rate of each pair: none is published on a day off.
  const latest = new Map<string, { date: string; value: number }>();
  for (const base of bases) {
    const to = [...new Set(rates.filter((r) => r.base === base).map((r) => r.quote))];
    try {
      const body = await getJson<FrankfurterSeries>(
        `https://api.frankfurter.dev/v1/${daysBefore(moment.date, defaultOf("markets", "history_days"))}..${moment.date}`
        + `?from=${base}&to=${to.join(",")}`);
      for (const quote of to) {
        const last = Object.entries(body.rates)
          .filter(([, v]) => typeof v[quote] === "number")
          .map(([date, v]) => ({ date, value: v[quote]! }))
          .sort((a, b) => a.date.localeCompare(b.date)).at(-1);
        if (last) latest.set(`${base}/${quote}`, last);
      }
    } catch (e) {
      log.warn("no exchange rates", { base, error: (e as Error).message });
    }
  }
  for (const { base, quote } of rates) {
    const last = latest.get(`${base}/${quote}`);
    if (last) out.push({ base, quote, as_of: last.date, value: last.value });
  }
  return out;
}

async function fetchQuote(item: MarketsConfig["quotes"][number], log: Logger): Promise<Markets["quotes"][number] | null> {
  try {
    const body = await getJson<YahooChart>(`https://query1.finance.yahoo.com/v8/finance/chart/${chartPath(item.symbol)}`);
    return readChart(body, item.name, item.symbol);
  } catch (e) {
    log.warn("no quote", { symbol: item.symbol, error: (e as Error).message });
    return null;
  }
}

/** The day's rates and quotes, or null when none of them can be had. */
export async function fetchMarkets(config: MarketsConfig, moment: Moment, log: Logger): Promise<Markets | null> {
  const [rates, quotes] = await Promise.all([
    fetchRates(config.rates, moment, log),
    Promise.all(config.quotes.map((q) => fetchQuote(q, log))),
  ]);
  const found = quotes.filter((q) => q !== null);
  if (!rates.length && !found.length) return null;
  return { version: 1, date: moment.date, fetched_at: moment.iso, rates, quotes: found };
}

const currency = matching(/^[A-Z]{3}$/, "a three-letter currency code");

export const markets: Collector<MarketsConfig, Markets> = {
  use: "markets",
  fields: {
    rates: optional(listOf(object({ base: required(currency), quote: required(currency) })), []),
    quotes: optional(listOf(object({ name: required(text), symbol: required(matching(/^[\w^.=-]{1,20}$/, "a Yahoo Finance symbol")) })), []),
  },
  file: "markets.json",
  stored: readMarkets,
  complete({ rates, quotes }, have) {
    const known = new Set([...have.rates.map((r) => `${r.base}/${r.quote}`), ...have.quotes.map((q) => q.symbol)]);
    return rates.every((r) => known.has(`${r.base}/${r.quote}`)) && quotes.every((q) => known.has(q.symbol));
  },
  fetch: async (wanted, moment, log) => (wanted.rates.length || wanted.quotes.length ? fetchMarkets(wanted, moment, log) : null),
};
