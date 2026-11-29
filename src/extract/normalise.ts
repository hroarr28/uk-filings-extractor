import { MONEY_FIELDS, type Extraction, type MoneyField, type RawExtraction } from "../schema.js";

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Parse common UK date spellings into YYYY-MM-DD. Returns the input when it cannot be read. */
export function normaliseDate(input: string | null): string | null {
  if (input === null) return null;
  const s = input.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  let m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\.?,?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS[m[2]!.slice(0, m[2]!.toLowerCase() === "sept" ? 4 : 3).toLowerCase()];
    if (month) return `${m[3]}-${pad(month)}-${pad(Number(m[1]))}`;
  }
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/.exec(s);
  if (m) {
    const year = m[3]!.length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
    return `${year}-${pad(Number(m[2]))}-${pad(Number(m[1]))}`;
  }
  return s;
}

/** Normalise a company number: strip spaces, upper-case and left-pad purely numeric numbers to 8 digits. */
export function normaliseCompanyNumber(input: string | null): string | null {
  if (input === null) return null;
  const s = input.replace(/[\s.]/g, "").toUpperCase();
  if (/^\d{1,8}$/.test(s)) return s.padStart(8, "0");
  return s;
}

/** Liabilities are reported as positive amounts whatever sign convention the page uses. */
const ALWAYS_POSITIVE: MoneyField[] = [
  "creditorsWithinOneYear",
  "creditorsAfterOneYear",
  "provisions",
];

/** Deterministic post-processing: units, signs, dates, identifiers. */
export function normaliseRaw(raw: RawExtraction): Extraction {
  const multiplier = raw.amountsIn === "thousands" ? 1000 : 1;
  const out: Extraction = {
    companyNumber: normaliseCompanyNumber(raw.companyNumber),
    companyName: raw.companyName?.trim() || null,
    periodStart: normaliseDate(raw.periodStart),
    periodEnd: normaliseDate(raw.periodEnd),
    averageEmployees: raw.averageEmployees,
    turnover: null,
    profitLoss: null,
    fixedAssets: null,
    currentAssets: null,
    debtors: null,
    cashAtBank: null,
    creditorsWithinOneYear: null,
    netCurrentAssets: null,
    totalAssetsLessCurrentLiabilities: null,
    creditorsAfterOneYear: null,
    provisions: null,
    netAssets: null,
    equity: null,
    directors: [...new Set(raw.directors.map((d) => d.trim()).filter(Boolean))],
  };
  for (const f of MONEY_FIELDS) {
    const v = raw[f];
    if (v === null || !Number.isFinite(v)) continue;
    let n = Math.round(v * multiplier);
    if (ALWAYS_POSITIVE.includes(f)) n = Math.abs(n);
    out[f] = n;
  }
  return out;
}
