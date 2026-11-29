import type { ParsedIxbrl } from "../ixbrl/parse.js";
import { deriveTruth } from "../ixbrl/truth.js";
import type { GroundTruth } from "../schema.js";

export interface ComparativeTruth {
  priorPeriodEnd: string;
  truth: GroundTruth;
  /** Reasons the document cannot be trusted as a source of prior-year truth. */
  excluded: string | null;
}

const RESTATED = /restate|prior (?:year|period) adjustment|correction of (?:an )?error/i;

/**
 * The balance-sheet date of the prior year: the latest instant earlier than the current period end
 * that appears in a context, or the day before the current period's start date.
 */
export function priorPeriodEnd(parsed: ParsedIxbrl, periodEnd: string): string | null {
  const counts = new Map<string, number>();
  for (const c of parsed.contexts.values()) {
    if (c.instant && c.instant < periodEnd) counts.set(c.instant, (counts.get(c.instant) ?? 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => (a[0] < b[0] ? 1 : -1));
  const earliestStart = [...parsed.contexts.values()]
    .filter((c) => c.endDate === periodEnd && c.startDate)
    .map((c) => c.startDate!)
    .sort()[0];
  if (earliestStart) {
    const d = new Date(`${earliestStart}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - 1);
    return d.toISOString().slice(0, 10);
  }
  return sorted[0]?.[0] ?? null;
}

/**
 * Prior-year ground truth from the comparative column of the following year's iXBRL.
 * Documents that mention a restatement are excluded outright, because the comparative may no
 * longer match what was originally filed. Directors are never scored (they can change).
 */
export function comparativeTruth(
  parsed: ParsedIxbrl,
  companyNumber: string,
  periodEnd: string,
): ComparativeTruth | null {
  const prior = priorPeriodEnd(parsed, periodEnd);
  if (!prior) return null;
  const { truth } = deriveTruth(parsed, { companyNumber, periodEnd: prior });
  delete truth.directors;
  delete truth.companyName; // names change between years
  const excluded = RESTATED.test(parsed.text) ? "restatement-language" : null;
  return { priorPeriodEnd: prior, truth, excluded };
}
