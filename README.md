# ai-digest

A daily digest of RSS articles. Each person's unread articles are pulled from
FreshRSS, digested by `codex`, committed to a private data repository, and
published as a static website with a one-screen dashboard (news, weather,
clocks, calendar, markets) and a timeline of earlier days.

The image holds the tool and the website only. Configuration, prompts,
secrets and data are all mounted at run time. The design, data formats and
reasons are in [DESIGN.md](DESIGN.md).

```
d0u9/ai-digest:<version>              linux/amd64, linux/arm64, on Docker Hub
ghcr.io/d0u9/ai-digest:<version>      the same, from a release tag
ghcr.io/d0u9/ai-digest:latest         the same, from GitHub Actions on master
```

## Commands

```
ai-digest channels            list the channels, one id a line
ai-digest config              check the configuration and the prompts; print it with its defaults
ai-digest pull --channel C    fetch C's articles from its source into the spool
ai-digest digest --channel C  run C's pipeline on them; collect the day's weather and markets
ai-digest archive [--no-push | --require-push] commit the spool to the data repository and push
ai-digest index               publish the digests as the news data contract says
ai-digest notify --url U      POST to U that data/index.json may have changed
ai-digest publish-web         copy the pages into the web root
ai-digest --version
```

A daily run is `pull` and `digest` for each of `channels`, then `archive` and
`index` once. `archive --no-push` commits without pushing, for a test host
that must not write to the data repository. Use `archive --require-push` to
return an error when the remote push fails while keeping the local commit.
After installing or upgrading,
run `publish-web` and `index`.

## Published data

`index` writes JSON files under `/web/data` for any reader; their format is
the [news data contract](contract/README.md). Serve `data/index.json` with
`Cache-Control: no-cache` and everything under `data/channels/` as `immutable`.
The pages in `web/` do not read this format; a separate project will replace
them.

Versions before the contract wrote `data/months/`, `data/days/` and
`data/latest.json` instead. `index` neither updates nor deletes these: a reader
left on them sees old news without an error, and digests deleted since stay
readable. When upgrading, first move every reader to `data/index.json`, then
delete the three by hand.

`index` leaves out a digest it cannot read, publishes the rest and exits with
an error; its log names the file to repair.

## Mounts

| Path | Contents | Used by |
|---|---|---|
| `/config/config.json` | Configuration, below | all |
| `/config/prompts/*.md` | What the readers care about: the files `instructions` names | digest, config |
| `/spool` | Files between `pull`, `digest` and `archive`, and `<channel>.<step>.codex-failure.txt` after codex failed; writable | pull, digest, archive |
| `/data` | Clone of the data repository; writable for archive, read-only for the others | pull, digest, archive, index |
| `/web` | Web root served by any static server; writable | index, publish-web |
| `/codex` | codex login (`auth.json`); writable | digest |
| `/secrets/freshrss/<account>` | That account's FreshRSS API password | pull |
| `/secrets/deploy_key` | Deploy key with write access to the data repository, mode 0600 | archive |

Secrets are files, never arguments or environment variables. `auth.json` and
the deploy key never go into an image or a repository.

## Configuration

One file, `/config/config.json`, for every command:

```json
{
  "version": 1,
  "timezone": "Europe/Berlin",
  "parallel": 2,
  "models": {
    "cheap": {"model": "small-model", "reasoning_effort": "low", "timeout": 300},
    "main": {"model": "example-model", "reasoning_effort": "medium", "timeout": 900},
    "checker": {"model": "example-model", "reasoning_effort": "medium", "timeout": 300}
  },
  "sources": {
    "rss": {"use": "freshrss", "url": "https://rss.example.com", "since": "24h", "max_window": "7d", "max_chars": 4000}
  },
  "pipelines": {
    "daily": [
      {"id": "reported", "use": "drop-reported", "days": 3},
      {"id": "sift", "use": "sift", "model": "cheap", "keep": 200},
      {"id": "write", "use": "write", "model": "main", "select": 60},
      {"id": "check-notes", "use": "check", "from": ["write"], "model": "checker", "target": "notes"},
      {"id": "check-summaries", "use": "check", "from": ["write"], "model": "checker", "target": "summaries"}
    ]
  },
  "channels": [
    {
      "id": "alice", "title": "Alice",
      "source": {"name": "rss", "account": "alice", "skip_feeds": ["example.net"]},
      "pipeline": "daily",
      "sections": ["World", "Tech"],
      "instructions": ["shared.md", "alice.md"]
    }
  ],
  "collect": [
    {"use": "weather", "places": [{"name": "Springfield", "latitude": 48.1, "longitude": 11.6}]},
    {"use": "markets", "rates": [{"base": "EUR", "quote": "USD"}], "quotes": [{"name": "Example Index", "symbol": "^XYZ"}]}
  ],
  "archive": {"branch": "main"}
}
```

| Part | Says | Read by |
|---|---|---|
| `parallel` | how many questions to codex may be open at once; 2 by default | digest |
| `models` | the models steps use, by name | digest |
| `sources` | where articles come from, by name | pull |
| `pipelines` | the steps that make a digest, by name | digest |
| `channels` | the digests to make, in the order they are published | all |
| `collect` | what else to save each day | digest |
| `archive` | the data repository's branch | archive |
| `log` | `level`: `debug`, `info`, `warn` or `error`; `format`: `text` or `json` | all but notify and publish-web |

`version`, `models`, `sources`, `pipelines` and `channels` are required. Where
there is a choice of kinds, `use` names one and the other fields are that
kind's. `ai-digest config` prints the file with every default filled in.

- A run is several calls, and every call checks the whole file: an unknown
  field, a wrong value or a name that nothing has is an error that says where.
- **Models.** `model` and `reasoning_effort`: null leaves them to codex.
  `timeout`: seconds for one question, 0 for no limit.
- **Sources.** Every source has `since` (how far back the first time) and
  `max_window` (at most, after an outage). `freshrss` adds `url`, `timeout`,
  `max_chars` (of an article's text, 0 for all) and `unread_only`.
- **Steps.** A pipeline is a graph. Each step has an `id`, and `from` lists the
  steps it takes from, all of them earlier in the list; left out, it is the step
  before, and `pulled` is what `pull` left. Steps that do not need each other
  run at the same time, as the two checks above do, and what several give is put
  together. `"enabled": false` switches a step off: the next takes from the one
  before it. Exactly one step writes the digest.

  | `use` | Takes | Gives | Does | Fields |
  |---|---|---|---|---|
  | `drop-reported` | articles | articles | leaves out what the last `days` days reported | `days` |
  | `sift` | articles | articles | looks at titles and openings, keeps what is worth reading in full, puts reports of one event together | `model`, `keep` (about how many; with no more than that it does nothing), `text_chars` (of each opening), `least_kept` (a smaller share of `keep` is a failure), `instructions` |
  | `write` | articles | digest | selects articles, groups them, writes the digest | `model`, `select` (about how many; null for no number), `instructions` (files after the channel's) |
  | `check` | digest | digest | compares the `notes` or the `summaries` with the articles | `model`, `target`, `min_quote` (characters of evidence), `most_cut` (share of a text that may be cut out) |

  When `sift` or a `check` fails, the digest goes on without it; when `write`
  does, there is none.

- **Channels.** `source` has the `name` of a source; for `freshrss` it adds the
  `account` and `skip_feeds`, feeds by exact title or sites by domain.
  `sections` fixes the digest's sections. `instructions` names files in
  `prompts/`; where they disagree, a later one wins.
- **Collect.** `weather` has `places`; `markets` has `rates` by ISO 4217 code and
  `quotes` by Yahoo Finance symbol. The day's first `digest` fetches them once
  for all channels.

The mount paths can be moved with `AI_DIGEST_CONFIG`, `AI_DIGEST_SPOOL`,
`AI_DIGEST_DATA`, `AI_DIGEST_WEB` and `AI_DIGEST_SECRETS`. To try other settings
for one call, point `AI_DIGEST_CONFIG` at another directory.

The website's browser fetches the live weather and air quality from
Open-Meteo, current exchange rates from Frankfurter, public holidays from
Nager.Date, and China's holidays with its make-up working days from
holiday-cn. Yahoo Finance does not let a browser on another site read its
quotes, so the page asks its own site for `quote/<symbol>?<query>`. To have
current quotes, route that path in the web server to
`https://query1.finance.yahoo.com/v8/finance/chart/<symbol>?<query>`, GET
only; for Caddy:

```
handle_path /quote/* {
	rewrite * /v8/finance/chart{uri}
	reverse_proxy https://query1.finance.yahoo.com {
		header_up Host {upstream_hostport}
	}
}
```

Without the route, quotes are shown as `digest` saved them. A market trading
now gets a small dot after its name.

## Example

```sh
docker run --rm \
  -v "$PWD/config:/config:ro" \
  -v "$PWD/spool:/spool" -v "$PWD/data:/data" -v "$PWD/web:/web" \
  -v "$PWD/codex:/codex" -v "$PWD/secrets:/secrets:ro" \
  d0u9/ai-digest:0.2.0 pull --channel alice
```

## Development

Node 24.

```sh
npm ci
npm test                 # the tool's tests
npm run check            # type checks
npm run build            # dist/ai-digest.mjs and web/dist
npm run fixtures -w web  # made-up data for the website
npm run dev -w web       # the website against that data
```

## Building

```sh
./buildx.sh 0.2.0
```

builds both architectures and pushes them to Docker Hub as
`d0u9/ai-digest:0.2.0` and `:latest`, after `docker login`. On an amd64 host
the arm64 half runs under QEMU. Pushing a tag `v0.2.0` builds the same
image in GitHub Actions and pushes it to ghcr.io; each push to `master`
updates ghcr.io `latest`, versioned by its short commit SHA. A manual run of
the `image` workflow on `master` does the same, and so does a run each day.

An image has the newest stable codex of the day it was built, so the daily
`latest` follows codex. A host that must not change by itself uses a version
instead. GitHub stops the daily run when the repository has had no activity for
60 days.

The workflow publishes with its own `GITHUB_TOKEN`; the GHCR package must grant
this repository write access.
