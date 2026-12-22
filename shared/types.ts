// The data formats, shared by the tool that writes them and the website that
// reads them. See DESIGN.md section 5 (data repository) and 9.1 (website).
// Types only: both sides import this with `import type`, so nothing here
// exists at run time.

/** Metadata of one article. No body is ever stored. */
export interface Article {
  title: string;
  url: string;
  feed: string;
  site: string;
  published: string;
}

/** One line of `articles/YYYY/MM/DD.jsonl` (5.4): an article pulled that
 * day, once, whoever pulled it. `article` is its ID (5.5). */
export interface ArticleRow extends Article {
  article: string;
  author: string;
}

export type PullStatus = "selected" | "dropped" | "skipped";

/** One line of `pulls/YYYY/MM/DD/<user>.jsonl` (5.4): what became of an
 * article in one person's run. Its metadata is in that day's articles. */
export interface PullRow {
  article: string;
  status: PullStatus;
}

/** A pulled article with its status, as digest leaves it in the spool. */
export interface PulledArticle extends ArticleRow {
  status: PullStatus;
}

export interface Window {
  from: string;
  to: string;
}

/** A digest with the metadata of the articles it refers to: the spool's
 * `<user>.json`, and what `index` publishes from. The data
 * repository keeps it as a StoredDigest, its articles in articles/. */
export interface Digest {
  version: 1;
  user: string;
  date: string;
  generated_at: string;
  /** Empty for digests imported from the first version. */
  run: {
    tool?: string;
    model?: string | null;
    reasoning_effort?: string | null;
    prompt_sha256?: string;
    window?: Window;
  };
  stats: { pulled?: number; skipped?: number; sent: number; selected: number };
  summary: string;
  highlights: { article: string; why: string }[];
  sections: {
    title: string;
    summary: string;
    items: { article: string; note: string }[];
  }[];
  articles: Record<string, Article>;
  /** The check against the articles' text; not in digests made before it. */
  checks?: DigestChecks;
}

/** What the check of a digest did. `notes` and `summaries` say whether each
 * part was checked; one codex failed on is published as it was written. */
export interface DigestChecks {
  notes: boolean;
  summaries: boolean;
  corrections: Correction[];
}

/** One text the check changed. */
export interface Correction {
  before: string;
  after: string;
  problems: { kind: "contradicted" | "unsupported"; claim: string }[];
}

/** `digests/YYYY/MM/DD/<user>.json` (5.2): a digest without its articles'
 * metadata, which articles/ keeps, joined by article ID. */
export type StoredDigest = Omit<Digest, "articles">;

export interface DailyWeather {
  code: number;
  min: number;
  max: number;
}

/** `weather.json` (5.3). `code` is the WMO weather code. */
export interface Weather {
  version: 1;
  date: string;
  fetched_at: string;
  source: "open-meteo";
  places: {
    name: string;
    latitude: number;
    longitude: number;
    now: { temperature: number; code: number };
    today: DailyWeather;
    tomorrow: DailyWeather | null;
  }[];
}

/** Which exchange rates and quotes the dashboard shows, from `markets`.
 * `symbol` is Yahoo Finance's, such as `^GSPC` or `000001.SS`. */
export interface MarketsConfig {
  rates: { base: string; quote: string }[];
  quotes: { name: string; symbol: string }[];
}

/** One value a day, oldest first. */
export type Series = { date: string; value: number }[];

/** The rates and quotes when the day's digest ran, each with the month
 * before it for a trend line: the spool's `markets.json`, and the website's.
 * The data repository keeps the day's values only (StoredMarkets); `index`
 * rebuilds the history from the days before. */
export interface Markets {
  version: 1;
  date: string;
  fetched_at: string;
  rates: { base: string; quote: string; as_of: string; value: number; history: Series }[];
  quotes: {
    name: string;
    symbol: string;
    currency: string | null;
    as_of: string;
    value: number;
    previous_close: number | null;
    history: Series;
    /** The regular session of the day the quote is from, when Yahoo gives it. */
    session?: { start: string; end: string };
  }[];
}

/** `markets/YYYY/MM/DD.json` (5.3): the day's values, without history. */
export interface StoredMarkets extends Omit<Markets, "rates" | "quotes"> {
  rates: Omit<Markets["rates"][number], "history">[];
  quotes: Omit<Markets["quotes"][number], "history">[];
}

/** `data/index.json` on the website (9.1). */
export interface SiteIndex {
  version: 1;
  generated_at: string;
  users: string[];
  months: { month: string; days: number; users: string[] }[];
  latest: { date: string | null; weather: Weather | null; markets: Markets | null };
  markets: MarketsConfig;
  links: LinkGroup[];
  clocks: Clock[];
  holidays: HolidayRegion[];
  /** Each configured person's dashboard, their own parts or the shared ones. */
  dashboards: Record<string, {
    weather: { name: string; latitude: number; longitude: number }[];
    links: LinkGroup[]; clocks: Clock[]; holidays: HolidayRegion[]; markets: MarketsConfig;
  }>;
}

/** `data/months/YYYY-MM.json` on the website (9.1). */
export interface Month {
  version: 1;
  month: string;
  users: string[];
  days: {
    date: string;
    weather: ({ name: string } & DailyWeather)[];
    digests: Record<string, { selected: number; summary: string; top: string }>;
  }[];
}


/** A group of links on the dashboard, from the configuration's `links`. */
export interface LinkGroup {
  title: string;
  items: { name: string; url: string }[];
}

/** A clock on the dashboard, from the configuration's `clocks`. */
export interface Clock {
  name: string;
  timezone: string;
}

/** Whose public holidays the dashboard lists, from `holidays`. */
export interface HolidayRegion {
  name: string;
  country: string;
  region?: string;
}

// ---- the published news data (contract/README.md) ------------------------------
//
// What an optional field holds may be unknown; it is then left out of the file.

export interface NewsArticle {
  title?: string;
  url?: string;
  published_at?: string;
  source?: { name: string; site?: string };
}

/** One thing that happened, and the articles that report it. */
export interface NewsStory {
  title?: string;
  summary?: string;
  articles: NewsArticle[];
}

/** What an issue says about itself, the same wherever it appears. */
export interface NewsIssueHead {
  id: string;
  date: string;
  generated_at: string;
  headline?: string;
  summary?: string;
  stats: { stories: number; articles_received?: number };
}

export interface NewsIssueEntry extends NewsIssueHead {
  href: string;
}

export interface NewsIssue extends NewsIssueHead {
  version: 1;
  channel: string;
  highlights: { story: string; why?: string }[];
  sections: { title: string; summary?: string; stories: string[] }[];
  stories: Record<string, NewsStory>;
}

export interface NewsArchive {
  version: 1;
  channel: string;
  issues: NewsIssueEntry[];
}

export interface NewsChannel {
  version: 1;
  id: string;
  title: string;
  latest?: NewsIssueEntry;
  archives: { from: string; to: string; issues: number; href: string }[];
}

export interface NewsIndex {
  version: 1;
  generated_at: string;
  channels: { id: string; title: string; href: string }[];
}
