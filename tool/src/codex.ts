// codex: the one place that starts it.

import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Failure } from "./failure.ts";
import { writeAtomic } from "./files.ts";
import { defaultOf } from "./defaults.ts";
import type { Logger } from "./logger.ts";
import { type Fields, optional, orNull, text, whole } from "./fields.ts";

/** A model as a step uses it. Null leaves the choice to codex. */
export interface Model {
  model: string | null;
  reasoning_effort: string | null;
  /** Seconds for one question; 0 for no limit. */
  timeout: number;
}

export const modelFields: Fields<Model> = {
  model: optional(orNull(text), null),
  reasoning_effort: optional(orNull(text), null),
  timeout: optional(whole(0), defaultOf("model", "timeout")),
};


interface Ended { code: string | null; signal?: string | null; timedOut: boolean; tail: string }

/** Runs codex with `input` to its end, or stops it after `timeout` seconds.
 * `code` is its exit status, or the error that kept it from starting. */
function start(log: Logger, args: string[], input: string, timeout: number): Promise<Ended> {
  return new Promise((done) => {
    // How much of each output stream a failure keeps, from its end.
    const most = defaultOf<number>("codex", "failure_tail");
    const child = spawn("codex", args);
    const tails = ["", ""];
    [child.stdout, child.stderr].forEach((stream, n) => {
      stream.setEncoding("utf8").on("data", (text: string) => { tails[n] = (tails[n] + text).slice(-most); });
    });
    let timedOut = false;
    const timers: NodeJS.Timeout[] = [];
    if (timeout) {
      timers.push(setTimeout(() => {
        timedOut = true;
        child.kill();
        timers.push(setTimeout(() => child.kill("SIGKILL"), defaultOf("codex", "kill_after_ms")));
      }, timeout * 1000));
    }
    const end = (code: string | null, signal?: string | null) => {
      timers.forEach(clearTimeout);
      // What still holds the output open must not keep this program running.
      child.stdout.destroy();
      child.stderr.destroy();
      done({ code, signal, timedOut, tail: tails.filter(Boolean).join("\n") });
    };
    child.on("error", (e: NodeJS.ErrnoException) => end(e.code ?? e.message));
    const exited = (code: number | null, signal: string | null) => end(code === null ? null : String(code), signal);
    child.on("close", exited);
    // Something it started may outlive it and hold its output open: then there
    // is no "close", and the answer is in its file all the same.
    child.on("exit", (code, signal) => { timers.push(setTimeout(() => exited(code, signal), defaultOf("codex", "drain_ms"))); });
    // Safe to go on: how it ends says whether what it did not read matters.
    child.stdin.on("error", (e) => log.debug("codex did not read all its input", { error: e.message }));
    child.stdin.end(input);
  });
}

/** Asks codex once and returns its answer, which `schema` constrains to T. */
export async function runCodex<T>(log: Logger, prompt: string, input: string, schema: unknown, codex: Model, failureFile: string): Promise<T> {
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
    const { code, signal, timedOut, tail } = await start(log, args, input, codex.timeout);
    if (code === "ENOENT") throw new Failure("codex not found");
    if (timedOut || code !== "0") {
      if (tail) writeAtomic(failureFile, tail);
      const seeFile = tail ? `; the end of its output is in ${failureFile}` : "";
      throw new Failure((timedOut ? `codex did not finish in ${codex.timeout} seconds` : `codex ended with ${code ?? signal}`) + seeFile);
    }
    try {
      return JSON.parse(fs.readFileSync(last, "utf8")) as T;
    } catch (e) {
      throw new Failure(`codex returned no JSON: ${(e as Error).message}`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
