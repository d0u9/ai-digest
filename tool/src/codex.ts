// codex: the one place that starts it. Used by digest and by check.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Config, Failure, writeAtomic } from "./common.ts";

/** How much of each of codex's output streams a failure keeps, from its end. */
const FAILURE_TAIL = 4000;

/** Asks codex once and returns its answer, which `schema` constrains to T. */
export function runCodex<T>(prompt: string, input: string, schema: unknown, codex: Config["codex"], failureFile: string): T {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ai-digest-"));
  try {
    const schemaPath = path.join(tmp, "schema.json");
    fs.writeFileSync(schemaPath, JSON.stringify(schema));
    const last = path.join(tmp, "last.json");
    const work = path.join(tmp, "work");
    fs.mkdirSync(work);
    // No shell: everything codex needs is in the input, which strangers wrote,
    // and in the container its commands cannot run, only waste time.
    const args = [
      "exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config",
      "--sandbox", "read-only", "--disable", "shell_tool", "--color", "never", "--cd", work,
      "--output-schema", schemaPath, "--output-last-message", last,
    ];
    if (codex.model) args.push("--model", codex.model);
    if (codex.reasoning_effort) args.push("-c", `model_reasoning_effort=${codex.reasoning_effort}`);
    args.push(prompt);
    // codex echoes its whole input, article text included, so its output
    // never goes to the log. A failure keeps the end of it in the spool.
    const result = spawnSync("codex", args, {
      input, encoding: "utf8", timeout: codex.timeout ? codex.timeout * 1000 : undefined,
      maxBuffer: 64 * 1024 * 1024,
    });
    const failed = result.error || result.status !== 0;
    const tail = [result.stdout, result.stderr].filter(Boolean).map((out) => out.slice(-FAILURE_TAIL)).join("\n");
    if (failed && tail) writeAtomic(failureFile, tail);
    const seeFile = tail ? `; the end of its output is in ${failureFile}` : "";
    const code = (result.error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") throw new Failure("codex not found");
    if (code === "ETIMEDOUT") throw new Failure(`codex did not finish in ${codex.timeout} seconds${seeFile}`);
    if (result.error) throw new Failure(`codex: ${result.error.message}${seeFile}`);
    if (result.status !== 0) throw new Failure(`codex exited with ${result.status ?? result.signal}${seeFile}`);
    try {
      return JSON.parse(fs.readFileSync(last, "utf8")) as T;
    } catch (e) {
      throw new Failure(`codex returned no JSON: ${(e as Error).message}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
