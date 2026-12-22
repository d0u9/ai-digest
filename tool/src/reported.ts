// The step drop-reported: what a recent digest selected is not sent again,
// and later steps learn what those digests said (DESIGN 5.6).

import { log } from "./common.ts";
import { optional, whole } from "./fields.ts";
import type { StepKind } from "./steps.ts";
import { recentlyReported } from "./store.ts";
import type { Articles } from "./work.ts";

export const dropReported: StepKind<{ days: number }, Articles, Articles> = {
  use: "drop-reported",
  takes: "articles",
  gives: "articles",
  optional: false,
  fields: { days: optional(whole(1), 3) },
  async run({ days }, input, { channel, date }) {
    const reported = recentlyReported(channel.id, date, days);
    const known = new Set(reported.map((r) => r.article));
    // Without the data repository mounted this is 0 every day, with no error.
    log("digest", `${channel.id}: ${known.size} articles reported in the last ${days} days to compare with`);
    return {
      value: { ...input, reported, items: input.items.filter((i) => !known.has(i.article.article)) },
      left_out: input.items.flatMap(({ article: { article } }) => (known.has(article) ? [{ article }] : [])),
    };
  },
};
