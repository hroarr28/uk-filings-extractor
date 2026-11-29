import type { GroundTruth, MoneyField } from "../schema.js";
import type { Fact, NumericFact, ParsedIxbrl, TextFact, XbrlContext } from "./parse.js";

export interface FilingId {
  companyNumber: string;
  periodEnd: string; // YYYY-MM-DD
}

/** Bulk product filenames look like Prod223_4320_01234567_20260331.html. */
export function parseFilingName(fileName: string): FilingId | null {
  const m = /_([A-Z0-9]{8})_(\d{4})(\d{2})(\d{2})(?:_[^.]*)?\.(?:html|xhtml|xml)$/i.exec(fileName);
  if (!m) return null;
  return { companyNumber: m[1]!.toUpperCase(), periodEnd: `${m[2]}-${m[3]}-${m[4]}` };
}

type PeriodKind = "instant" | "duration";

interface ConceptRule {
  names: string[];
  period: PeriodKind;
  /** Dimension members that must be present (local names). Any one alternative may match. */
  requireDims?: Record<string, string>[];
  /** Dimensions that may be present without changing the meaning of the fact. */
  allowDims?: string[];
}

const MATURITY = "MaturitiesOrExpirationPeriodsDimension";
const CURRENT_NONCURRENT = "FinancialInstrumentCurrentNon-currentDimension";

export const MONEY_RULES: Record<MoneyField, ConceptRule> = {
  turnover: { names: ["TurnoverRevenue", "Turnover"], period: "duration" },
  profitLoss: { names: ["ProfitLoss", "ProfitLossForPeriod"], period: "duration" },
  fixedAssets: { names: ["FixedAssets"], period: "instant" },
  currentAssets: { names: ["CurrentAssets"], period: "instant" },
  debtors: { names: ["Debtors"], period: "instant" },
  cashAtBank: { names: ["CashBankOnHand", "CashBankInHand"], period: "instant" },
  creditorsWithinOneYear: {
    names: ["Creditors", "CreditorsDueWithinOneYear"],
    period: "instant",
    requireDims: [
      { [MATURITY]: "WithinOneYear" },
      { [CURRENT_NONCURRENT]: "CurrentFinancialInstruments" },
    ],
    allowDims: [CURRENT_NONCURRENT],
  },
  netCurrentAssets: { names: ["NetCurrentAssetsLiabilities"], period: "instant" },
  totalAssetsLessCurrentLiabilities: {
    names: ["TotalAssetsLessCurrentLiabilities"],
    period: "instant",
  },
  creditorsAfterOneYear: {
    names: ["Creditors", "CreditorsDueAfterOneYear"],
    period: "instant",
    requireDims: [
      { [MATURITY]: "AfterOneYear" },
      { [CURRENT_NONCURRENT]: "NonCurrentFinancialInstruments" },
    ],
    allowDims: [CURRENT_NONCURRENT],
  },
  provisions: {
    names: ["ProvisionsForLiabilitiesBalanceSheetSubtotal", "ProvisionsForLiabilitiesCharges"],
    period: "instant",
  },
  netAssets: {
    names: ["NetAssetsLiabilities", "NetAssetsLiabilitiesIncludingPensionAssetLiability"],
    period: "instant",
  },
  equity: { names: ["Equity", "ShareholderFunds"], period: "instant" },
};

function contextMatches(
  ctx: XbrlContext | undefined,
  periodEnd: string,
  rule: Pick<ConceptRule, "period" | "requireDims" | "allowDims">,
): boolean {
  if (!ctx) return false;
  if (rule.period === "instant" && ctx.instant !== periodEnd) return false;
  if (rule.period === "duration" && ctx.endDate !== periodEnd) return false;
  const alternatives = rule.requireDims ?? [{}];
  return alternatives.some((required) => {
    for (const [dim, member] of Object.entries(required)) {
      if (ctx.dims[dim] !== member) return false;
    }
    const allowed = new Set([...Object.keys(required), ...(rule.allowDims ?? [])]);
    return Object.keys(ctx.dims).every((d) => allowed.has(d));
  });
}

export interface TruthResult {
  truth: GroundTruth;
  /** Fields where visible tagged facts disagreed with each other (first value is kept). */
  conflicts: string[];
}

export function normaliseNameForSet(name: string): string {
  return name
    .toUpperCase()
    .replace(/\b(MR|MRS|MS|MISS|DR|SIR)\b\.?/g, " ")
    .replace(/[^A-Z\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Derive ground truth for one filing from its iXBRL facts. Only *visible* facts count, so the
 * model is never scored on numbers that exist solely in the hidden header.
 */
export function deriveTruth(parsed: ParsedIxbrl, id: FilingId): TruthResult {
  const truth: GroundTruth = {};
  const conflicts: string[] = [];
  const visible = parsed.facts.filter((f) => !f.hidden);
  const numeric = visible.filter((f): f is NumericFact => f.kind === "numeric");
  const text = visible.filter((f): f is TextFact => f.kind === "text");

  const compactText = parsed.text.replace(/\s+/g, "");
  if (compactText.includes(id.companyNumber)) truth.companyNumber = id.companyNumber;
  truth.periodEnd = id.periodEnd;

  for (const [field, rule] of Object.entries(MONEY_RULES) as [MoneyField, ConceptRule][]) {
    const matches = numeric.filter(
      (f) =>
        rule.names.includes(f.name) &&
        f.value !== null &&
        contextMatches(parsed.contexts.get(f.contextRef), id.periodEnd, rule),
    );
    if (matches.length === 0) continue;
    const values = [...new Set(matches.map((m) => m.value as number))];
    if (values.length > 1) conflicts.push(field);
    truth[field] = values[0]!;
  }

  const employees = numeric.find(
    (f) =>
      f.name === "AverageNumberEmployeesDuringPeriod" &&
      f.value !== null &&
      contextMatches(parsed.contexts.get(f.contextRef), id.periodEnd, { period: "duration" }),
  );
  if (employees && employees.value !== null) truth.averageEmployees = employees.value;

  const name = text.find((f) => f.name === "EntityCurrentLegalOrRegisteredName" && f.text);
  if (name) truth.companyName = name.text;

  const directorFacts = text.filter(
    (f) =>
      (f.name === "NameEntityOfficer" || f.name === "DirectorSigningFinancialStatements") &&
      f.text.length > 1,
  );
  const directors = new Map<string, string>();
  for (const f of directorFacts) {
    const key = normaliseNameForSet(f.text);
    if (key && !directors.has(key)) directors.set(key, f.text);
  }
  if (directors.size > 0) truth.directors = [...directors.values()];

  return { truth, conflicts };
}

export function factsByName(facts: Fact[], name: string): Fact[] {
  return facts.filter((f) => f.name === name);
}
