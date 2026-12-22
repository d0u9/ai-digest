// Checks a directory of published files against the news data contract
// (contract/README.md): the schema, and the rules a schema cannot express.
// That a file never changes under its href takes two publications to see, so
// it is not checked here.

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Ajv2020 } from "ajv/dist/2020.js";
import type { NewsArchive, NewsChannel, NewsIndex, NewsIssue, NewsIssueEntry } from "../../shared/types.ts";

export const CONTRACT = path.resolve(import.meta.dirname, "../../contract");

type ArchiveRef = NewsChannel["archives"][number];
interface Files { index: NewsIndex; channel: NewsChannel; archive: NewsArchive; issue: NewsIssue }

const ajv = new Ajv2020({ allErrors: true });
ajv.addSchema(JSON.parse(fs.readFileSync(path.join(CONTRACT, "schema.json"), "utf8")) as object, "contract");

const duplicates = (ids: string[]) => ids.length !== new Set(ids).size;
/** The names of the checks that failed. */
const failed = (checks: Record<string, boolean>) => Object.keys(checks).filter((name) => !checks[name]);

function issueProblems(issue: NewsIssue, { href: _, ...listed }: NewsIssueEntry, channel: string): string[] {
  const { version: __, channel: owner, highlights, sections, stories, ...head } = issue;
  const lists = [highlights.map((h) => h.story), ...sections.map((s) => s.stories)];
  const known = new Set(Object.keys(stories));
  return failed({
    "belongs to another channel": owner === channel,
    "head differs from its entry": isDeepStrictEqual(head, listed),
    "stories and the ids naming them differ": isDeepStrictEqual(new Set(lists.flat()), known),
    "a list names a story twice": !lists.some(duplicates),
    "stats.stories is not the number of stories": head.stats.stories === known.size,
  });
}

function archiveProblems({ issues, channel: owner }: NewsArchive, ref: ArchiveRef, channel: string): string[] {
  return failed({
    "belongs to another channel": owner === channel,
    "number of issues differs from the channel": issues.length === ref.issues,
    "issues are not newest first": issues.every((e, i) => i === 0 || e.date <= issues[i - 1]!.date),
    "from or to is wrong": issues[0]!.date === ref.to && issues.at(-1)!.date === ref.from,
  });
}

/** `ref` with its href, relative to `file`, made relative to the root. */
const located = <T extends { href: string }>(ref: T, file: string): T =>
  ({ ...ref, href: path.posix.join(path.posix.dirname(file), ref.href) });

function channelProblems(channel: NewsChannel, ref: NewsIndex["channels"][number], entries: NewsIssueEntry[]): string[] {
  const { archives } = channel;
  return failed({
    "id or title differs from the index": channel.id === ref.id && channel.title === ref.title,
    "latest is not the newest issue": isDeepStrictEqual(channel.latest && located(channel.latest, ref.href), entries[0]),
    "archives overlap or are not newest first": archives.every((a, i) => i === 0 || a.to < archives[i - 1]!.from),
    "issue ids repeat": !duplicates(entries.map((e) => e.id)),
  });
}

/** Everything wrong with the files under `root`; empty when they keep the contract. */
export function contractProblems(root: string): string[] {
  const problems: string[] = [];
  const report = (file: string, found: string[]) => problems.push(...found.map((p) => `${file}: ${p}`));
  const read = <K extends keyof Files>(kind: K, file: string): Files[K] | null => {
    if (!fs.existsSync(path.join(root, file))) { report(file, ["missing"]); return null; }
    const value: unknown = JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));
    const validate = ajv.getSchema(`contract#/$defs/${kind}`)!;
    if (validate(value)) return value as Files[K];
    report(file, [ajv.errorsText(validate.errors)]);
    return null;
  };

  const index = read("index", "index.json");
  if (!index) return problems;
  if (duplicates(index.channels.map((c) => c.id))) report("index.json", ["channel ids repeat"]);
  for (const ref of index.channels) {
    const channel = read("channel", ref.href);
    if (!channel) continue;
    const entries: NewsIssueEntry[] = [];
    for (const a of channel.archives) {
      const file = located(a, ref.href).href;
      const archive = read("archive", file);
      if (!archive) continue;
      report(file, archiveProblems(archive, a, ref.id));
      entries.push(...archive.issues.map((e) => located(e, file)));
    }
    report(ref.href, channelProblems(channel, ref, entries));
    for (const entry of entries) {
      const issue = read("issue", entry.href);
      if (issue) report(entry.href, issueProblems(issue, entry, ref.id));
    }
  }
  return problems;
}
