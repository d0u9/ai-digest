// The parts of the configuration that belong to one feature each. The feature
// declares its fields; config.ts reads whatever is listed here.

import { type ArchiveSettings, archiveFields } from "./archive.ts";
import { type Field, type Fields, section } from "./fields.ts";
import { type LogSettings, logSettings } from "./stderr-log.ts";

export interface Parts { archive: ArchiveSettings; log: LogSettings }

export const PARTS: Fields<Parts> = {
  archive: section(archiveFields),
  log: section(logSettings),
} satisfies Record<string, Field<object>>;
