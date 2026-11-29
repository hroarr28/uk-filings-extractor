import { MONEY_FIELDS, type Extraction, type MoneyField } from "../schema.js";

export type CheckLevel = "hard" | "soft";

export interface CheckResult {
  id: string;
  level: CheckLevel;
  passed: boolean;
  message: string;
}

export interface ValidationReport {
  checks: CheckResult[];
  /** True when every hard check passed. */
  passed: boolean;
  hardFailures: number;
  softFailures: number;
  ungrounded: MoneyField[];
}

const TOLERANCE = 2; // pounds; rounding differences in presented accounts

const near = (a: number, b: number) => Math.abs(a - b) <= TOLERANCE;
const fmt = (n: number) => n.toLocaleString("en-GB");

export const COMPANY_NUMBER_RE = /^(?:\d{8}|[A-Z]{2}\d{6})$/;

export function isIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** All integers that appear in the text, read with UK thousands separators. */
export function numbersInText(text: string): Set<number> {
  const set = new Set<number>();
  for (const m of text.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)) {
    const n = Number(m[0].replace(/,/g, ""));
    if (Number.isFinite(n)) set.add(Math.round(n));
  }
  return set;
}

export function isGrounded(value: number, numbers: Set<number>): boolean {
  const abs = Math.abs(Math.round(value));
  if (abs === 0) return true;
  if (numbers.has(abs)) return true;
  return abs % 1000 === 0 && numbers.has(abs / 1000);
}

/** Deterministic accounting checks over a normalised extraction. */
export function validateExtraction(e: Extraction, sourceText?: string): ValidationReport {
  const checks: CheckResult[] = [];
  const add = (id: string, level: CheckLevel, passed: boolean, message: string) =>
    checks.push({ id, level, passed, message });

  if (e.companyNumber !== null) {
    add(
      "company-number-format",
      "hard",
      COMPANY_NUMBER_RE.test(e.companyNumber),
      `company number "${e.companyNumber}" should be 8 digits or a 2-letter prefix plus 6 digits`,
    );
  }
  if (e.periodEnd !== null) {
    add(
      "period-end-date",
      "hard",
      isIsoDate(e.periodEnd),
      `period end "${e.periodEnd}" must be YYYY-MM-DD`,
    );
  }
  if (e.periodStart && e.periodEnd && isIsoDate(e.periodStart) && isIsoDate(e.periodEnd)) {
    const days = (Date.parse(e.periodEnd) - Date.parse(e.periodStart)) / 86_400_000;
    add(
      "period-length",
      "hard",
      days > 0 && days <= 550,
      `period ${e.periodStart} to ${e.periodEnd} should be positive and at most 18 months`,
    );
  }

  const { currentAssets, creditorsWithinOneYear, netCurrentAssets, fixedAssets } = e;
  if (currentAssets !== null && creditorsWithinOneYear !== null && netCurrentAssets !== null) {
    const expected = currentAssets - creditorsWithinOneYear;
    // Accounts often show a further current-asset line (prepayments and accrued income) below the
    // current-assets subtotal, which makes net current assets larger than the simple difference.
    // A positive gap is therefore accepted as a hard pass and only flagged softly; a negative gap
    // cannot be explained that way and remains a hard failure.
    const gap = netCurrentAssets - expected;
    add(
      "net-current-assets",
      "hard",
      gap >= -TOLERANCE,
      `net current assets ${fmt(netCurrentAssets)} should equal current assets ${fmt(currentAssets)} minus creditors due within one year ${fmt(creditorsWithinOneYear)} = ${fmt(expected)}`,
    );
    if (gap > TOLERANCE) {
      const printed = sourceText ? isGrounded(gap, numbersInText(sourceText)) : false;
      add(
        "net-current-assets-extra-lines",
        "soft",
        printed,
        `net current assets exceed current assets minus creditors by ${fmt(gap)}; ${
          sourceText
            ? "that figure is not printed in the document"
            : "check for prepayments or accrued income shown below current assets"
        }`,
      );
    }
  }
  const talcl = e.totalAssetsLessCurrentLiabilities;
  if (talcl !== null && netCurrentAssets !== null) {
    const expected = (fixedAssets ?? 0) + netCurrentAssets;
    add(
      "total-assets-less-current-liabilities",
      "hard",
      near(talcl, expected),
      `total assets less current liabilities ${fmt(talcl)} should equal fixed assets ${fmt(fixedAssets ?? 0)} plus net current assets ${fmt(netCurrentAssets)} = ${fmt(expected)}`,
    );
  }
  if (talcl !== null && e.netAssets !== null) {
    const expected = talcl - (e.creditorsAfterOneYear ?? 0) - (e.provisions ?? 0);
    add(
      "net-assets",
      "soft",
      near(e.netAssets, expected),
      `net assets ${fmt(e.netAssets)} usually equals total assets less current liabilities ${fmt(talcl)} minus long-term creditors and provisions = ${fmt(expected)}`,
    );
  }
  if (e.netAssets !== null && e.equity !== null) {
    add(
      "equity-equals-net-assets",
      "hard",
      near(e.netAssets, e.equity),
      `total equity ${fmt(e.equity)} must equal net assets ${fmt(e.netAssets)} (the balance sheet must balance)`,
    );
  }
  if (currentAssets !== null) {
    for (const part of ["cashAtBank", "debtors"] as const) {
      const v = e[part];
      if (v !== null) {
        add(
          `${part}-within-current-assets`,
          "hard",
          v <= currentAssets + TOLERANCE,
          `${part} ${fmt(v)} cannot exceed current assets ${fmt(currentAssets)}`,
        );
      }
    }
    if (e.cashAtBank !== null && e.debtors !== null) {
      add(
        "cash-plus-debtors",
        "hard",
        e.cashAtBank + e.debtors <= currentAssets + TOLERANCE,
        `cash ${fmt(e.cashAtBank)} plus debtors ${fmt(e.debtors)} cannot exceed current assets ${fmt(currentAssets)}`,
      );
    }
  }
  const nonNegative: MoneyField[] = [
    "fixedAssets",
    "currentAssets",
    "debtors",
    "cashAtBank",
    "creditorsWithinOneYear",
    "creditorsAfterOneYear",
    "provisions",
  ];
  for (const f of nonNegative) {
    const v = e[f];
    if (v !== null && v < 0)
      add(
        `${f}-sign`,
        "hard",
        false,
        `${f} should be reported as a positive amount, got ${fmt(v)}`,
      );
  }
  if (e.averageEmployees !== null) {
    add(
      "employees-range",
      "hard",
      e.averageEmployees >= 0 && e.averageEmployees < 100_000,
      `average employees ${e.averageEmployees} is out of range`,
    );
  }

  const ungrounded: MoneyField[] = [];
  if (sourceText) {
    const numbers = numbersInText(sourceText);
    for (const f of MONEY_FIELDS) {
      const v = e[f];
      if (v !== null && !isGrounded(v, numbers)) ungrounded.push(f);
    }
    if (ungrounded.length > 0) {
      add(
        "numbers-grounded",
        "soft",
        false,
        `values not found in the document text: ${ungrounded.join(", ")}`,
      );
    }
  }

  const hardFailures = checks.filter((c) => c.level === "hard" && !c.passed).length;
  const softFailures = checks.filter((c) => c.level === "soft" && !c.passed).length;
  return { checks, passed: hardFailures === 0, hardFailures, softFailures, ungrounded };
}
