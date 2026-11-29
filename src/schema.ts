import { z } from "zod";

/**
 * Monetary fields extracted for the *current* reporting period.
 * Values are whole pounds (GBP). Negative values mean a liability-side or loss figure
 * exactly as the accounts present it (for example net liabilities are negative net assets).
 */
export const MONEY_FIELDS = [
  "turnover",
  "profitLoss",
  "fixedAssets",
  "currentAssets",
  "debtors",
  "cashAtBank",
  "creditorsWithinOneYear",
  "netCurrentAssets",
  "totalAssetsLessCurrentLiabilities",
  "creditorsAfterOneYear",
  "provisions",
  "netAssets",
  "equity",
] as const;

export type MoneyField = (typeof MONEY_FIELDS)[number];

export const SCALAR_FIELDS = [
  "companyNumber",
  "companyName",
  "periodEnd",
  "averageEmployees",
] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];

export const ALL_FIELDS = [...SCALAR_FIELDS, ...MONEY_FIELDS, "directors"] as const;
export type FieldName = (typeof ALL_FIELDS)[number];

const nullableNumber = z.number().nullable();

/** The raw shape Gemma is asked to return (also sent to Ollama as a JSON-schema constraint). */
export const RawExtractionSchema = z.object({
  companyNumber: z.string().nullable(),
  companyName: z.string().nullable(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  amountsIn: z.enum(["pounds", "thousands"]),
  averageEmployees: nullableNumber,
  turnover: nullableNumber,
  profitLoss: nullableNumber,
  fixedAssets: nullableNumber,
  currentAssets: nullableNumber,
  debtors: nullableNumber,
  cashAtBank: nullableNumber,
  creditorsWithinOneYear: nullableNumber,
  netCurrentAssets: nullableNumber,
  totalAssetsLessCurrentLiabilities: nullableNumber,
  creditorsAfterOneYear: nullableNumber,
  provisions: nullableNumber,
  netAssets: nullableNumber,
  equity: nullableNumber,
  directors: z.array(z.string()),
});
export type RawExtraction = z.infer<typeof RawExtractionSchema>;

/** Normalised extraction after deterministic post-processing (units applied, strings tidied). */
export const ExtractionSchema = z.object({
  companyNumber: z.string().nullable(),
  companyName: z.string().nullable(),
  periodStart: z.string().nullable(),
  periodEnd: z.string().nullable(),
  averageEmployees: nullableNumber,
  turnover: nullableNumber,
  profitLoss: nullableNumber,
  fixedAssets: nullableNumber,
  currentAssets: nullableNumber,
  debtors: nullableNumber,
  cashAtBank: nullableNumber,
  creditorsWithinOneYear: nullableNumber,
  netCurrentAssets: nullableNumber,
  totalAssetsLessCurrentLiabilities: nullableNumber,
  creditorsAfterOneYear: nullableNumber,
  provisions: nullableNumber,
  netAssets: nullableNumber,
  equity: nullableNumber,
  directors: z.array(z.string()),
});
export type Extraction = z.infer<typeof ExtractionSchema>;

/** Ground truth derived from iXBRL tags. Missing keys mean "not tagged in the filing". */
export type GroundTruth = Partial<Record<ScalarField | MoneyField, string | number>> & {
  directors?: string[];
};

export function emptyExtraction(): Extraction {
  return {
    companyNumber: null,
    companyName: null,
    periodStart: null,
    periodEnd: null,
    averageEmployees: null,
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
    directors: [],
  };
}

/** Tunable prompt and pipeline configuration. Only this object is changed by the tuning loop. */
export const PromptConfigSchema = z.object({
  version: z.number().int().nonnegative(),
  guidance: z.array(z.string().min(1).max(400)).max(16),
  options: z.object({
    /** Re-ask Gemma once with the failed validator messages when hard checks fail. */
    repairOnValidationFailure: z.boolean(),
    /** Drop numbers that cannot be found anywhere in the source text. */
    dropUngroundedNumbers: z.boolean(),
  }),
  notes: z.string().max(2000).optional(),
});
export type PromptConfig = z.infer<typeof PromptConfigSchema>;
