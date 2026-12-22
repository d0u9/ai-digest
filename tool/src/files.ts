// Reading and writing files.

import fs from "node:fs";
import path from "node:path";
import { Failure } from "./failure.ts";

export function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Failure(`${file}: ${(e as Error).message}`);
  }
}

export function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw e;
  }
}

/** Write beside the final name and rename into place, so a reader never sees half a file. */
export function writeAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644 });
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function writeJson(file: string, value: unknown, indent: number | undefined = 2): void {
  writeAtomic(file, JSON.stringify(value, null, indent) + "\n");
}

export function writeJsonl(file: string, rows: unknown[]): void {
  writeAtomic(file, rows.map((r) => JSON.stringify(r) + "\n").join(""));
}

export function readJsonl<T>(file: string): T[] {
  return fs.readFileSync(file, "utf8").split("\n").flatMap((line, i) => {
    if (!line.trim()) return [];
    try {
      return [JSON.parse(line) as T];
    } catch (e) {
      throw new Failure(`${file} line ${i + 1}: ${(e as Error).message}`);
    }
  });
}
