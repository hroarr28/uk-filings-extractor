import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../config.js";
import type { SampleEntry, Split } from "../data/sample.js";
import { extractFromText, type ExtractionOutcome } from "../extract/extract.js";
import { systemPrompt } from "../extract/prompt.js";
import type { LlmClient } from "../gemma/client.js";
import { parseIxbrl } from "../ixbrl/parse.js";
import { deriveTruth, parseFilingName } from "../ixbrl/truth.js";
import type { Logger } from "../log.js";
import { ALL_FIELDS, type FieldName, type GroundTruth, type PromptConfig } from "../schema.js";
import { scoreDocument, type DocScore } from "./score.js";

export interface LoadedDoc {
  file: string;
  split: Split;
  text: string;
  truth: GroundTruth;
}

export function loadDoc(entry: Pick<SampleEntry, "file" | "split">, rawDir = PATHS.raw): LoadedDoc {
  const html = fs.readFileSync(path.join(rawDir, entry.file), "utf8");
  const parsed = parseIxbrl(html);
  const id = parseFilingName(entry.file);
  if (!id) throw new Error(`unrecognised filing name ${entry.file}`);
  return {
    file: entry.file,
    split: entry.split,
    text: parsed.text,
    truth: deriveTruth(parsed, id).truth,
  };
}

export interface DocResult {
  file: string;
  split: Split;
  outcome: ExtractionOutcome;
  score: DocScore;
  cached: boolean;
}

export interface FieldStat {
  scored: number;
  correct: number;
  exact: number;
  missing: number;
}

export interface EvalSummary {
  label: string;
  model: string;
  configVersion: number;
  splits: Split[];
  documents: number;
  fieldsScored: number;
  /** Primary metric: share of (document, field) pairs correct within tolerance. */
  fieldAccuracy: number;
  exactFieldAccuracy: number;
  /** Share of documents where every scored field is correct. */
  documentAccuracy: number;
  validatorPassRate: number;
  repairRate: number;
  parseFailureRate: number;
  spuriousPerDoc: number;
  perField: Partial<Record<FieldName, FieldStat & { accuracy: number }>>;
  meanSecondsPerDoc: number;
  totalSeconds: number;
  promptTokens: number;
  outputTokens: number;
}

export function cacheKey(model: string, config: PromptConfig, text: string): string {
  return createHash("sha256")
    .update(JSON.stringify({ model, system: systemPrompt(config), options: config.options, text }))
    .digest("hex")
    .slice(0, 24);
}

export interface RunOptions {
  label: string;
  cacheDir?: string | null;
  log: Logger;
}

const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

/** Run extraction over documents (sequentially: one local GPU) and score against iXBRL truth. */
export async function runEval(
  client: LlmClient,
  config: PromptConfig,
  docs: LoadedDoc[],
  opts: RunOptions,
): Promise<{ summary: EvalSummary; results: DocResult[] }> {
  const started = Date.now();
  const results: DocResult[] = [];
  const cacheDir = opts.cacheDir === undefined ? path.join(PATHS.runs, "cache") : opts.cacheDir;
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });

  for (const [i, doc] of docs.entries()) {
    const key = cacheKey(client.model, config, doc.text);
    const cacheFile = cacheDir ? path.join(cacheDir, `${key}.json`) : null;
    let outcome: ExtractionOutcome;
    let cached = false;
    if (cacheFile && fs.existsSync(cacheFile)) {
      outcome = JSON.parse(fs.readFileSync(cacheFile, "utf8")) as ExtractionOutcome;
      cached = true;
    } else {
      try {
        outcome = await extractFromText(client, config, doc.text);
      } catch (err) {
        opts.log.info(`[${opts.label}] ${doc.file} error: ${(err as Error).message}`);
        throw err;
      }
      if (cacheFile) fs.writeFileSync(cacheFile, JSON.stringify(outcome));
    }
    const score = scoreDocument(outcome.extraction, doc.truth);
    results.push({ file: doc.file, split: doc.split, outcome, score, cached });
    opts.log.info(
      `[${opts.label}] ${i + 1}/${docs.length} ${doc.file} ${score.correct}/${score.scored} fields` +
        ` validators=${outcome.validation.passed ? "pass" : "fail"}${outcome.repaired ? " repaired" : ""}` +
        ` ${cached ? "cached" : `${(outcome.durationMs / 1000).toFixed(1)}s`}`,
    );
  }
  return {
    summary: summarise(opts.label, client.model, config, results, Date.now() - started),
    results,
  };
}

export function summarise(
  label: string,
  model: string,
  config: PromptConfig,
  results: DocResult[],
  wallMs: number,
): EvalSummary {
  const perField: Partial<Record<FieldName, FieldStat & { accuracy: number }>> = {};
  let scored = 0;
  let correct = 0;
  let exact = 0;
  for (const r of results) {
    for (const f of r.score.fields) {
      const s = (perField[f.field] ??= {
        scored: 0,
        correct: 0,
        exact: 0,
        missing: 0,
        accuracy: 0,
      });
      s.scored++;
      if (f.correct) s.correct++;
      if (f.exact) s.exact++;
      if (f.missing) s.missing++;
    }
    scored += r.score.scored;
    correct += r.score.correct;
    exact += r.score.exact;
  }
  const ordered: typeof perField = {};
  for (const name of ALL_FIELDS) {
    const s = perField[name];
    if (s) ordered[name] = { ...s, accuracy: round(s.correct / s.scored) };
  }
  const n = results.length || 1;
  return {
    label,
    model,
    configVersion: config.version,
    splits: [...new Set(results.map((r) => r.split))],
    documents: results.length,
    fieldsScored: scored,
    fieldAccuracy: round(scored ? correct / scored : 0),
    exactFieldAccuracy: round(scored ? exact / scored : 0),
    documentAccuracy: round(results.filter((r) => r.score.correct === r.score.scored).length / n),
    validatorPassRate: round(results.filter((r) => r.outcome.validation.passed).length / n),
    repairRate: round(results.filter((r) => r.outcome.repaired).length / n),
    parseFailureRate: round(results.filter((r) => r.outcome.parseError !== null).length / n),
    spuriousPerDoc: round(results.reduce((a, r) => a + r.score.spurious.length, 0) / n, 3),
    perField: ordered,
    meanSecondsPerDoc: round(results.reduce((a, r) => a + r.outcome.durationMs, 0) / n / 1000, 1),
    totalSeconds: round(wallMs / 1000, 0),
    promptTokens: results.reduce((a, r) => a + r.outcome.promptTokens, 0),
    outputTokens: results.reduce((a, r) => a + r.outcome.outputTokens, 0),
  };
}

/** Per-document view safe to commit: identifiers and scores only, no names or extracted text. */
export function publicDocRows(results: DocResult[]) {
  return results.map((r) => ({
    file: r.file,
    split: r.split,
    scored: r.score.scored,
    correct: r.score.correct,
    wrongFields: r.score.fields.filter((f) => !f.correct).map((f) => f.field),
    validatorsPassed: r.outcome.validation.passed,
    failedChecks: r.outcome.validation.checks.filter((c) => !c.passed).map((c) => c.id),
    repaired: r.outcome.repaired,
    seconds: Math.round(r.outcome.durationMs / 100) / 10,
  }));
}
