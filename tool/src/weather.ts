// The day's weather at some places (DESIGN 5.3), from Open-Meteo.

import type { Weather } from "../../shared/types.ts";
import type { Collector } from "./collect.ts";
import { type Moment } from "./common.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";
import { listOf, number, object, required, text } from "./fields.ts";
import { readWeather } from "./store.ts";

export interface Place { name: string; latitude: number; longitude: number }

interface Forecast {
  current: { temperature_2m: number; weather_code: number };
  daily: { weather_code: number[]; temperature_2m_min: number[]; temperature_2m_max: number[] };
}

/** The day's weather at every place, or null when it cannot be had. It is
 * decoration: a failure is reported and the digest goes on without it. */
export async function fetchWeather(places: Place[], moment: Moment, log: Logger): Promise<Weather | null> {
  const query = new URLSearchParams({
    latitude: places.map((p) => p.latitude).join(","),
    longitude: places.map((p) => p.longitude).join(","),
    current: "temperature_2m,weather_code",
    daily: "weather_code,temperature_2m_max,temperature_2m_min",
    timezone: "auto",
    forecast_days: "2",
  });
  try {
    const response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`,
      { signal: AbortSignal.timeout(defaultOf("weather", "timeout_ms")) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json() as Forecast | Forecast[];
    const data = Array.isArray(body) ? body : [body];
    if (data.length !== places.length) throw new Error(`${data.length} forecasts for ${places.length} places`);
    const daily = (d: Forecast, i: number) => {
      const code = d.daily.weather_code[i], min = d.daily.temperature_2m_min[i], max = d.daily.temperature_2m_max[i];
      if (code === undefined || min === undefined || max === undefined) throw new Error("short forecast");
      return { code, min, max };
    };
    return {
      version: 1,
      date: moment.date,
      fetched_at: moment.iso,
      source: "open-meteo",
      places: places.map((p, i) => {
        const d = data[i]!;
        return {
          name: p.name, latitude: p.latitude, longitude: p.longitude,
          now: { temperature: d.current.temperature_2m, code: d.current.weather_code },
          today: daily(d, 0),
          tomorrow: daily(d, 1),
        };
      }),
    };
  } catch (e) {
    log.warn("no weather today", { error: (e as Error).message });
    return null;
  }
}

const key = (p: Place) => `${p.name}@${p.latitude},${p.longitude}`;

export const weather: Collector<{ places: Place[] }, Weather> = {
  use: "weather",
  fields: { places: required(listOf(object({ name: required(text), latitude: required(number), longitude: required(number) }))) },
  file: "weather.json",
  stored: readWeather,
  complete({ places }, have) {
    const known = new Set(have.places.map(key));
    return places.every((p) => known.has(key(p)));
  },
  fetch: async ({ places }, moment, log) => (places.length ? fetchWeather(places, moment, log) : null),
};
