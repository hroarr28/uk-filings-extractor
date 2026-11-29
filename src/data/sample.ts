import { createHash } from "node:crypto";
import { MONEY_FIELDS, type GroundTruth } from "../schema.js";
import type { ParsedIxbrl } from "../ixbrl/parse.js";
import type { TruthResult } from "../ixbrl/truth.js";

export type Split = "train" | "dev" | "test";

export interface SampleEntry {
  file: string;
  companyNumber: string;
  periodEnd: string;
  split: Split;
  textChars: number;
  truthFields: number;
  sha256: string;
}

export interface SampleManifest {
  source: string;
  bulkDate: string;
  seed: string;
  maxTextChars: number;
  createdAt: string;
  candidatesScanned: number;
  entries: SampleEntry[];
}

/** Stable pseudo-random ordering: sort by sha256(seed + name). */
export function seededOrder(names: string[], seed: string): string[] {
  const key = (n: string) => createHash("sha256").update(`${seed}:${n}`).digest("hex");
  return [...names].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
}

const GROUP_DIMENSIONS = ["GroupCompanyDataDimension", "ConsolidatedGroupCompanyDimension"];

export interface EligibilityResult {
  ok: boolean;
  reason?: string;
}

export function isEligible(
  parsed: ParsedIxbrl,
  truth: TruthResult,
  maxTextChars: number,
): EligibilityResult {
  if (parsed.text.length > maxTextChars) return { ok: false, reason: "too-long" };
  for (const c of parsed.contexts.values()) {
    if (Object.keys(c.dims).some((d) => GROUP_DIMENSIONS.includes(d))) {
      return { ok: false, reason: "group-accounts" };
    }
  }
  if (truth.conflicts.length > 0) return { ok: false, reason: "conflicting-tags" };
  const t = truth.truth;
  if (t.netAssets === undefined && t.equity === undefined) {
    return { ok: false, reason: "no-balance-sheet" };
  }
  if (countMoneyFields(t) < 4) return { ok: false, reason: "too-few-figures" };
  return { ok: true };
}

export function countMoneyFields(t: GroundTruth): number {
  return MONEY_FIELDS.filter((f) => t[f] !== undefined).length;
}

/** Assign splits in order: first `train`, then `dev`, then `test`. */
export function assignSplits(
  files: string[],
  split: { train: number; dev: number; test: number },
): { file: string; split: Split }[] {
  return files.map((file, i) => ({
    file,
    split: i < split.train ? "train" : i < split.train + split.dev ? "dev" : "test",
  }));
}
