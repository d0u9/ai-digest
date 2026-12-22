# News data contract

The JSON files that `ai-digest` publishes and any reader, such as a website or
a data hub, may read. `ai-digest` owns this contract: it defines the format and
the version. A reader asks for changes here and declares only the fields it
uses.

- [`schema.json`](schema.json): the exact form of each file (JSON Schema
  2020-12). It accepts any of the four; to require one, use `index`,
  `channel`, `archive` or `issue` under `$defs`.
- [`examples/`](examples/): a complete made-up site. `alice` has two months,
  `bob` has no issue on the latest day, `carol` has none yet, and
  `science-weekly` is neither a person nor daily.

`tool/test/contract.test.ts` checks the examples against the schema and the
rules below; `tool/test/tool.test.ts` does the same for what `index` writes.

## Model

- A **channel** is a series of issues: one per channel the configuration lists.
- An **issue** is one edition of a channel, complete in one file.
- An **archive** lists the issues of a channel over some period: today a month.
- A **story** is one thing that happened. It holds the **articles** that
  report it: today one, later as many feeds as cover it.

Each file points only at the level below it:

```
index.json                                      the channels
channels/alice/channel.<hash>.json              alice's newest issue and her archives
channels/alice/archive-2026-09.<hash>.json      the issues of one period, without their stories
channels/alice/issues/2026-09-27.<hash>.json    one issue with its stories
```

Only the location of `index.json` is fixed. A reader reaches every other file
through an `href` and never builds a path, so the layout and the length of a
period may change without a new version.

## Rules

**Files**

- `index.json` is the only file that changes. **What an `href` names never
  changes**: different content gets a different `href`, and that changes the
  file holding it, up to `index.json`. Three things follow:
  - replacing `index.json` publishes everything at once, and a reader that
    starts from it always sees one consistent state;
  - an `href` equal to the one seen last means nothing below it changed;
  - `index.json` is served with `Cache-Control: no-cache`, every other file as
    `immutable`.
- An `href` is a relative URL, resolved as usual against the file it appears
  in. It never leads upwards, so everything of a channel is under one
  directory, and a web server can restrict access to it.
- The producer writes the new files first and replaces `index.json`
  atomically last. A file no longer reachable stays for at least a day, for
  readers that hold an older `index.json`; then it is deleted. A reader that
  finds a file missing loads `index.json` again.

**Identifiers**

- An `id` is opaque and safe in a URL. No reader takes a date out of it.
- Channel ids are unique; issue ids are unique within their channel. Both stay
  when an issue is generated again, so a reader stores issues under them.
- A story's id is its key in `stories`, and means something in that issue only.
- `highlights` and `sections` name stories by id. Every id named exists, every
  story is named, and no list names one twice.

**Values**

- A time is RFC 3339 with its offset. A `date` is `YYYY-MM-DD` in the
  producer's time zone: the day the issue is for, whenever it was generated.
  Several issues may share a date.
- An issue's head (`id` to `stats`) is the same in the issue, in its archive
  and in `latest`.
- `title` of a story is the one to show; `title` of an article is that
  article's own.
- `stats.stories` is the number of stories, 0 when nothing was worth picking;
  `stats.articles_received`, how many articles had arrived for the issue,
  including any left unread.
- Text is plain: no HTML or Markdown. Titles and names are one line; elsewhere
  a newline separates paragraphs. It comes from outside sites and a model, so
  a reader never renders it as markup.
- A `url` is `http` or `https`, without a user name or password. A reader
  still checks it.
- What is not known is left out, never `null` or an empty string. An empty
  list is `[]`. The schema's `required` says what is always there.

**Order**

- Channels are in the configured order, then those no longer configured, by id.
- Archives and issues are newest first by `date`; the producer orders issues of
  one date. Archives of one channel do not share a date, and `from` and `to`
  are the dates of its oldest and newest issue.
- `latest` is the first issue of the first archive. A channel with no issue
  has no `latest` and no archives.
- Highlights, sections, the stories of a section and the articles of a story
  are in editorial order. The keys of `stories` have no order.

## Reading

| To | Do |
|---|---|
| Show a channel's newest issue | Follow the channel, then `latest` |
| Find the issues of a date | In the channel, take the archive whose `from` and `to` enclose it; in that, the entries with the `date` |
| Link to one issue | Keep its channel, `date` and `id` |
| Go to the issue before or after | Take the neighbouring entry, or the neighbouring archive's end |
| Copy everything new | Go down only where an `href` differs from the one seen last |

## Changes

- **Adding** an optional field or a new kind of file keeps the version. A
  reader ignores fields it does not know. The schema is strict on purpose: it
  checks the producer, and readers do not validate with it.
- **Anything else** (removing, renaming, a new type or meaning, making a
  required field optional) increments `version`, the same number in every
  file. One version is published at a time: all files are rebuilt, and every
  reader is changed and deployed together with `ai-digest`.
- A reader that meets another `version` says so and shows nothing from the
  file.
- New content gets a field of its own. There is no list of mixed blocks and no
  free-form `extra` field.

What is not news, such as weather, markets or links, is not part of this
contract. Neither is how an issue was made (model, prompt, pull window): that
stays in the data repository.

## Status

`index` writes this format; [DESIGN.md](../DESIGN.md), section 9.1, says how it
derives it. The pages in `web/` still read the format before it and are to be
deleted.
