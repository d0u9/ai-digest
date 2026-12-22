// index: publish the data repository's digests as the news data contract
// describes (contract/README.md): a channel per person, an issue per digest,
// an archive per month.
//
//     <web>/data/index.json                                 the channels; the only file that changes
//     <web>/data/channels/<user>/channel.<hash>.json        their newest issue and their archives
//     <web>/data/channels/<user>/archive-YYYY-MM.<hash>.json
//     <web>/data/channels/<user>/issues/YYYY-MM-DD.<hash>.json
//
// Everything is derived on every run. A name holds its content's hash, so what
// did not change is not written again, and nothing can be out of date.

import fs from "node:fs";
import path from "node:path";
import type {
  Article, Digest, NewsArchive, NewsArticle, NewsChannel, NewsIndex, NewsIssue, NewsIssueEntry, NewsStory,
} from "../../shared/types.ts";
import { dirs } from "./environment.ts";
import { Failure } from "./failure.ts";
import { readText, writeAtomic, writeJson } from "./files.ts";
import { sha256 } from "./text.ts";
import { now } from "./time.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";
import { type Config, ordered, titleOf } from "./config.ts";
import { digestDates, digestUsers, readDigest } from "./store.ts";

/** The modification time of every file index.json leads to. `sweep` sets the
 * real time once nothing leads to a file any more, and counts from there. */
const IN_USE = 0;

// ---- a digest as an issue ------------------------------------------------------

// What is not known is undefined here, which JSON leaves out.
const text = (value: string): string | undefined => value.trim() || undefined;
const line = (value: string): string | undefined => text(value.replace(/\s+/g, " "));

/** An http or https link without credentials, in the form URL gives it. */
function link(value: string): string | undefined {
  const url = URL.canParse(value) ? new URL(value) : null;
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.href : undefined;
}

/** A time that says its offset; without one, the moment is not known. A year
 * past 9999, from a feed's broken clock, has no RFC 3339 form. */
function time(value: string): string | undefined {
  if (!/(Z|[+-]\d\d:\d\d)$/.test(value) || Number.isNaN(Date.parse(value))) return undefined;
  const iso = new Date(value).toISOString();
  return /^\d{4}-/.test(iso) ? iso : undefined;
}

function newsArticle(a: Article): NewsArticle | null {
  const name = line(a.feed);
  const article: NewsArticle = {
    title: line(a.title), url: link(a.url), published_at: time(a.published),
    source: name ? { name, site: text(a.site) } : undefined,
  };
  return Object.values(article).some((v) => v !== undefined) ? article : null;
}

/** Each article a digest names is a story of its own, under the article's ID. */
function storiesOf(log: Logger, d: Digest): Map<string, NewsStory> {
  const items = d.sections.flatMap((s) => s.items);
  const named = new Set([...d.highlights, ...items].map((x) => x.article));
  const stories = new Map<string, NewsStory>();
  for (const id of named) {
    const article = d.articles[id] && newsArticle(d.articles[id]);
    if (!article) continue;
    const notes = items.filter((i) => i.article === id).map((i) => text(i.note));
    stories.set(id, { title: article.title, summary: notes.find(Boolean), articles: [article] });
  }
  if (stories.size < named.size) {
    log.warn("articles without metadata left out", { channel: d.user, date: d.date, articles: named.size - stories.size });
  }
  return stories;
}

function issueOf(log: Logger, d: Digest): NewsIssue {
  const stories = storiesOf(log, d);
  const known = (ids: string[]) => [...new Set(ids)].filter((id) => stories.has(id));
  const highlights = known(d.highlights.map((h) => h.article)).map((story) => ({
    story, why: text(d.highlights.find((h) => h.article === story)!.why),
  }));
  return {
    version: 1,
    channel: d.user,
    id: d.date,
    date: d.date,
    generated_at: d.generated_at,
    headline: highlights[0] && stories.get(highlights[0].story)!.title,
    summary: text(d.summary),
    stats: { stories: stories.size, articles_received: d.stats.pulled },
    highlights,
    sections: d.sections.flatMap((s) => {
      const listed = known(s.items.map((i) => i.article));
      // The contract needs a title, and the model may leave it empty.
      return listed.length ? [{ title: line(s.title) ?? "-", summary: text(s.summary), stories: listed }] : [];
    }),
    stories: Object.fromEntries(stories),
  };
}

/** A stored digest as an issue, or null when it cannot be read: one damaged
 * file must not keep everyone's other digests from being published. */
function readIssue(log: Logger, date: string, user: string): NewsIssue | null {
  try {
    return issueOf(log, readDigest(date, user)!);
  } catch (e) {
    log.error("digest left out", { channel: user, date, error: (e as Error).message });
    return null;
  }
}

// ---- files ---------------------------------------------------------------------

/** Writes `<directory>/<stem>.<hash>.json` unless it is there, adds it to
 * `used`, and returns its name. */
function publish(directory: string, stem: string, value: unknown, used: Set<string>): string {
  const json = JSON.stringify(value);
  const name = `${stem}.${sha256(json).slice(0, 12)}.json`;
  const file = path.join(directory, name);
  // Compared, not only looked for: a host that lost power may have left half of it.
  if (readText(file) !== json) writeAtomic(file, json);
  if (fs.statSync(file).mtimeMs !== IN_USE) fs.utimesSync(file, IN_USE, IN_USE);
  used.add(file);
  return name;
}

/** Deletes what has not been in `used` for `grace_hours`: a reader may still
 * hold the index.json that led to it. */
function sweep(directory: string, used: Set<string>): void {
  if (!fs.existsSync(directory)) return;
  const at = Date.now(), grace = defaultOf<number>("index", "grace_hours") * 3600_000;
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (!entry.isFile() || used.has(file)) continue;
    const since = fs.statSync(file).mtimeMs;
    if (since === IN_USE) fs.utimesSync(file, at / 1000, at / 1000);
    else if (at - since > grace) fs.rmSync(file, { force: true });
  }
}

/** Publishes a person's issues, given newest first, and returns the name of
 * their channel file. */
function publishChannel(directory: string, user: string, title: string, all: NewsIssue[], used: Set<string>): string {
  const months = new Map<string, NewsIssueEntry[]>();
  for (const issue of all) {
    const href = `issues/${publish(path.join(directory, "issues"), issue.id, issue, used)}`;
    const { version: _v, channel: _c, highlights: _h, sections: _s, stories: _t, ...head } = issue;
    const month = issue.date.slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), { ...head, href }]);
  }
  const archives = [...months].map(([month, issues]) => {
    const archive: NewsArchive = { version: 1, channel: user, issues };
    return {
      from: issues.at(-1)!.date, to: issues[0]!.date, issues: issues.length,
      href: publish(directory, `archive-${month}`, archive, used),
    };
  });
  const latest = [...months.values()][0]?.[0];
  const channel: NewsChannel = { version: 1, id: user, title, latest, archives };
  return publish(directory, "channel", channel, used);
}

export function run(log: Logger, config: Config): void {
  const data = path.join(dirs.web, "data");
  const root = path.join(data, "channels");
  const byUser = new Map<string, NewsIssue[]>();
  let unread = 0;
  for (const date of digestDates().reverse()) {
    for (const user of digestUsers(date)) {
      const issue = readIssue(log, date, user);
      if (!issue) unread++;
      byUser.set(user, [...(byUser.get(user) ?? []), ...(issue ? [issue] : [])]);
    }
  }
  const used = new Set<string>();
  const titles = new Map(config.channels.map((c) => [c.id, titleOf(c)]));
  const channels = ordered(config, [...titles.keys(), ...byUser.keys()]).map((user) => {
    const title = titles.get(user) ?? user;
    return { id: user, title, href: `channels/${user}/${publishChannel(path.join(root, user), user, title, byUser.get(user) ?? [], used)}` };
  });
  // Last, so everything it leads to is in place; only then does anything age.
  writeJson(path.join(data, "index.json"), { version: 1, generated_at: now(config.timezone).iso, channels } satisfies NewsIndex);
  sweep(root, used);
  log.info("published", { channels: channels.length, issues: [...byUser.values()].flat().length });
  if (unread) throw new Failure(`${unread} digests could not be read and were left out; the rest is published`);
}
