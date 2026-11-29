import fs from "node:fs";
import path from "node:path";
import { extractFromText } from "../extract/extract.js";
import { scoreDocument } from "../eval/score.js";
import type { LlmClient } from "../gemma/client.js";
import type { Logger } from "../log.js";
import { MONEY_FIELDS, type FieldName, type PromptConfig } from "../schema.js";
import { SPIKE_DIR } from "./candidates.js";
import { classifyFailure, type FailureCategory } from "./classify.js";
import type { Prepared } from "./prepare.js";

export type Mode = "vision" | "ocr";
export type PageMode = "single" | "multi";

export interface RunCondition {
  model: string;
  mode: Mode;
  pages: PageMode;
  label: string;
}

/** Fields compared in the primary score: the balance-sheet and P&L figures plus the period end. */
export const PRIMARY_FIELDS: FieldName[] = ["periodEnd", ...MONEY_FIELDS];

export interface WrongField {
  field: FieldName;
  truth: unknown;
  predicted: unknown;
  category: FailureCategory | null;
}

export interface PageResult {
  idHash: string;
  sentPages: number;
  primaryScored: number;
  primaryCorrect: number;
  allScored: number;
  allCorrect: number;
  validatorsPassed: boolean;
  parseError: boolean;
  seconds: number;
  promptTokens: number;
  /** Per scored field: whether it matched. */
  fields: Record<string, boolean>;
  wrong: WrongField[];
}

export interface ConditionSummary {
  label: string;
  model: string;
  mode: Mode;
  pages: PageMode;
  docs: number;
  meanPagesSent: number;
  primaryScored: number;
  primaryCorrect: number;
  primaryAccuracy: number;
  allScored: number;
  allCorrect: number;
  allAccuracy: number;
  docsAllPrimaryCorrect: number;
  docsAllCorrect: number;
  validatorPass: number;
  parseFailures: number;
  meanSecondsPerDoc: number;
  totalSeconds: number;
  fieldAccuracy: Record<string, { scored: number; correct: number }>;
  failureCategories: Record<string, number>;
}

const r4 = (n: number) => Math.round(n * 10_000) / 10_000;

export function summarisePages(cond: RunCondition, results: PageResult[]): ConditionSummary {
  const sum = (f: (r: PageResult) => number) => results.reduce((a, r) => a + f(r), 0);
  const primaryScored = sum((r) => r.primaryScored);
  const allScored = sum((r) => r.allScored);
  const totalSeconds = sum((r) => r.seconds);
  const fieldAccuracy: Record<string, { scored: number; correct: number }> = {};
  const failureCategories: Record<string, number> = {};
  for (const r of results) {
    for (const [field, ok] of Object.entries(r.fields)) {
      const entry = (fieldAccuracy[field] ??= { scored: 0, correct: 0 });
      entry.scored++;
      if (ok) entry.correct++;
    }
    for (const w of r.wrong) {
      if (w.category) failureCategories[w.category] = (failureCategories[w.category] ?? 0) + 1;
    }
  }
  return {
    label: cond.label,
    model: cond.model,
    mode: cond.mode,
    pages: cond.pages,
    docs: results.length,
    meanPagesSent: Math.round((sum((r) => r.sentPages) / (results.length || 1)) * 10) / 10,
    primaryScored,
    primaryCorrect: sum((r) => r.primaryCorrect),
    primaryAccuracy: r4(primaryScored ? sum((r) => r.primaryCorrect) / primaryScored : 0),
    allScored,
    allCorrect: sum((r) => r.allCorrect),
    allAccuracy: r4(allScored ? sum((r) => r.allCorrect) / allScored : 0),
    docsAllPrimaryCorrect: results.filter((r) => r.primaryCorrect === r.primaryScored).length,
    docsAllCorrect: results.filter((r) => r.allCorrect === r.allScored).length,
    validatorPass: results.filter((r) => r.validatorsPassed).length,
    parseFailures: results.filter((r) => r.parseError).length,
    meanSecondsPerDoc: Math.round((totalSeconds / (results.length || 1)) * 10) / 10,
    totalSeconds: Math.round(totalSeconds),
    fieldAccuracy,
    failureCategories,
  };
}

/** Pages sent for a document under a condition. */
export function pagesFor(item: Prepared, pages: PageMode): number[] {
  return pages === "single" ? [item.selectedPage] : item.sentPages;
}

const MAX_TEXT_CHARS = 12_000;

/** OCR text of the given pages joined with page markers, trimmed so the prompt fits the context window. */
export function joinPageText(texts: { page: number; text: string }[]): string {
  const share = Math.floor(MAX_TEXT_CHARS / Math.max(texts.length, 1));
  return texts
    .map(
      ({ page, text }) =>
        `--- Page ${page} ---\n${text.length > share ? text.slice(0, share) : text}`,
    )
    .join("\n\n");
}

export async function runCondition(
  client: LlmClient,
  config: PromptConfig,
  cond: RunCondition,
  items: Prepared[],
  log: Logger,
): Promise<{
  summary: ConditionSummary;
  results: PageResult[];
  extractions: Record<string, unknown>;
}> {
  const results: PageResult[] = [];
  const extractions: Record<string, unknown> = {};
  for (const [i, item] of items.entries()) {
    const pages = pagesFor(item, cond.pages);
    const texts = pages.map((page) => ({
      page,
      text: fs.readFileSync(item.ocrText[String(page)]!, "utf8"),
    }));
    const sentText = texts.map((t) => t.text).join("\n");
    const allText = (JSON.parse(fs.readFileSync(item.allOcrPath, "utf8")) as string[]).join("\n");
    const outcome =
      cond.mode === "vision"
        ? await extractFromText(
            client,
            config,
            "",
            pages.map((page) => fs.readFileSync(item.images[String(page)]!).toString("base64")),
          )
        : await extractFromText(client, config, joinPageText(texts));
    const score = scoreDocument(outcome.extraction, item.truth);
    const primary = score.fields.filter((f) => PRIMARY_FIELDS.includes(f.field));
    const wrong: WrongField[] = score.fields
      .filter((f) => !f.correct)
      .map((f) => {
        const truth = item.truth[f.field as keyof typeof item.truth];
        const predicted = outcome.extraction[f.field as keyof typeof outcome.extraction];
        return {
          field: f.field,
          truth,
          predicted,
          category: classifyFailure(f.field, truth, predicted, sentText, allText),
        };
      });
    results.push({
      idHash: item.idHash,
      sentPages: pages.length,
      primaryScored: primary.length,
      primaryCorrect: primary.filter((f) => f.correct).length,
      allScored: score.scored,
      allCorrect: score.correct,
      validatorsPassed: outcome.validation.passed,
      parseError: outcome.parseError !== null,
      seconds: outcome.durationMs / 1000,
      promptTokens: outcome.promptTokens,
      fields: Object.fromEntries(score.fields.map((f) => [f.field, f.correct])),
      wrong,
    });
    extractions[item.idHash] = outcome.extraction;
    log.info(
      `[${cond.label}] ${i + 1}/${items.length} ${item.idHash} pages=${pages.length} primary ${primary.filter((f) => f.correct).length}/${primary.length}` +
        ` all ${score.correct}/${score.scored} validators=${outcome.validation.passed ? "pass" : "fail"} ${(outcome.durationMs / 1000).toFixed(1)}s tokens=${outcome.promptTokens}`,
    );
    // Partial results survive an interruption.
    fs.mkdirSync(path.join(SPIKE_DIR, "results"), { recursive: true });
    fs.writeFileSync(
      path.join(SPIKE_DIR, "results", `${cond.label}.partial.json`),
      JSON.stringify({ results, extractions }),
    );
  }
  const summary = summarisePages(cond, results);
  const dir = path.join(SPIKE_DIR, "results");
  fs.writeFileSync(
    path.join(dir, `${cond.label}.json`),
    JSON.stringify({ summary, results, extractions }, null, 2),
  );
  fs.rmSync(path.join(dir, `${cond.label}.partial.json`), { force: true });
  return { summary, results, extractions };
}
