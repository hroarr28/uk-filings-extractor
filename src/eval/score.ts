import { MONEY_FIELDS, type Extraction, type FieldName, type GroundTruth } from "../schema.js";
import { normaliseNameForSet } from "../ixbrl/truth.js";

export interface FieldScore {
  field: FieldName;
  /** Within tolerance (numbers) or normalised match (strings). */
  correct: boolean;
  exact: boolean;
  missing: boolean;
}

export interface DocScore {
  fields: FieldScore[];
  scored: number;
  correct: number;
  exact: number;
  /** Fields the model filled although the filing has no tagged value (not penalised). */
  spurious: FieldName[];
}

/** Numeric tolerance: within £1 or 0.5% of the true value. */
export function withinTolerance(pred: number, truth: number): boolean {
  return Math.abs(pred - truth) <= Math.max(1, Math.abs(truth) * 0.005);
}

export function normaliseCompanyName(name: string): string {
  return name
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/\bLTD\b\.?/g, "LIMITED")
    .replace(/\bPLC\b\.?/g, "PUBLIC LIMITED COMPANY")
    .replace(/\bCO\b\.?/g, "COMPANY")
    .replace(/[^A-Z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function namesMatch(a: string, b: string): boolean {
  const x = normaliseNameForSet(a);
  const y = normaliseNameForSet(b);
  if (x === y) return true;
  const xs = x.split(" ");
  const ys = y.split(" ");
  const lastX = xs[xs.length - 1];
  const lastY = ys[ys.length - 1];
  return lastX === lastY && xs[0]?.[0] === ys[0]?.[0];
}

/** Share of true director names that were found in the prediction. */
export function directorRecall(pred: string[], truth: string[]): number {
  if (truth.length === 0) return 1;
  const found = truth.filter((t) => pred.some((p) => namesMatch(p, t))).length;
  return found / truth.length;
}

export function scoreDocument(pred: Extraction, truth: GroundTruth): DocScore {
  const fields: FieldScore[] = [];
  const push = (field: FieldName, correct: boolean, exact: boolean, missing: boolean) =>
    fields.push({ field, correct, exact, missing });

  if (truth.companyNumber !== undefined) {
    const ok = pred.companyNumber === truth.companyNumber;
    push("companyNumber", ok, ok, pred.companyNumber === null);
  }
  if (truth.companyName !== undefined) {
    const p = pred.companyName;
    const exact =
      p !== null && p.trim().toUpperCase() === String(truth.companyName).trim().toUpperCase();
    const ok =
      p !== null && normaliseCompanyName(p) === normaliseCompanyName(String(truth.companyName));
    push("companyName", ok, exact, p === null);
  }
  if (truth.periodEnd !== undefined) {
    const ok = pred.periodEnd === truth.periodEnd;
    push("periodEnd", ok, ok, pred.periodEnd === null);
  }
  if (truth.averageEmployees !== undefined) {
    const p = pred.averageEmployees;
    const t = Number(truth.averageEmployees);
    push("averageEmployees", p !== null && Math.abs(p - t) <= 0.5, p === t, p === null);
  }
  const spurious: FieldName[] = [];
  for (const f of MONEY_FIELDS) {
    const t = truth[f];
    const p = pred[f];
    if (t === undefined) {
      if (p !== null && p !== 0) spurious.push(f);
      continue;
    }
    const tn = Number(t);
    push(
      f,
      p !== null && withinTolerance(p, tn),
      p !== null && Math.round(p) === Math.round(tn),
      p === null,
    );
  }
  if (truth.directors !== undefined) {
    const recall = directorRecall(pred.directors, truth.directors);
    const exact = recall === 1 && directorRecall(truth.directors, pred.directors) === 1;
    push("directors", recall === 1, exact, pred.directors.length === 0);
  }
  return {
    fields,
    scored: fields.length,
    correct: fields.filter((f) => f.correct).length,
    exact: fields.filter((f) => f.exact).length,
    spurious,
  };
}
