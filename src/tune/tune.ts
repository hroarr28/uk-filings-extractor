import { z } from "zod";
import { extractJsonObject, type LlmClient } from "../gemma/client.js";
import type { Logger } from "../log.js";
import { FIELD_GUIDE } from "../extract/prompt.js";
import { PromptConfigSchema, type FieldName, type PromptConfig } from "../schema.js";
import { runEval, type DocResult, type EvalSummary, type LoadedDoc } from "../eval/run.js";

export const ProposalSchema = z.object({
  rationale: z.string(),
  guidance: z.array(z.string()).max(12),
  options: z.object({
    repairOnValidationFailure: z.boolean(),
    dropUngroundedNumbers: z.boolean(),
  }),
});
export type Proposal = z.infer<typeof ProposalSchema>;

export interface TuningStep {
  iteration: number;
  candidateVersion: number;
  rationale: string;
  guidance: string[];
  options: PromptConfig["options"];
  droppedGuidance: string[];
  train: number;
  dev: number | null;
  accepted: boolean;
  reason: string;
  startedAt: string;
  seconds: number;
}

export interface TuningResult {
  baseline: PromptConfig;
  best: PromptConfig;
  baselineTrain: EvalSummary;
  baselineDev: EvalSummary;
  bestTrain: EvalSummary;
  bestDev: EvalSummary;
  steps: TuningStep[];
}

export interface ErrorExample {
  field: FieldName;
  truth: string;
  predicted: string;
  context: string;
}

function formatGbp(n: number): string {
  return Math.abs(n).toLocaleString("en-GB");
}

/** Find the true value in the text and return a short window around it, so the proposer sees the layout. */
export function contextSnippet(text: string, truth: unknown, width = 160): string {
  const needles =
    typeof truth === "number" ? [formatGbp(truth), String(Math.abs(truth))] : [String(truth)];
  for (const needle of needles) {
    if (!needle || needle === "0") continue;
    const i = text.indexOf(needle);
    if (i >= 0) {
      return text
        .slice(Math.max(0, i - width), i + needle.length + width / 2)
        .replace(/\s*\n\s*/g, " / ");
    }
  }
  return "";
}

export function collectErrors(results: DocResult[], docs: LoadedDoc[], limit = 12): ErrorExample[] {
  const byFile = new Map(docs.map((d) => [d.file, d]));
  const out: ErrorExample[] = [];
  // Round-robin over documents so one messy filing cannot dominate the digest.
  const perDoc = results.map((r) =>
    r.score.fields.filter((f) => !f.correct && f.field !== "directors"),
  );
  for (let round = 0; out.length < limit && perDoc.some((p) => p.length > round); round++) {
    for (const [i, wrong] of perDoc.entries()) {
      const f = wrong[round];
      if (!f || out.length >= limit) continue;
      const r = results[i]!;
      const doc = byFile.get(r.file);
      if (!doc) continue;
      const truth = doc.truth[f.field as keyof typeof doc.truth];
      const predicted = r.outcome.extraction[f.field as keyof typeof r.outcome.extraction];
      out.push({
        field: f.field,
        truth: JSON.stringify(truth),
        predicted: JSON.stringify(predicted),
        context: contextSnippet(doc.text, truth),
      });
    }
  }
  return out;
}

export function proposalPrompt(
  current: PromptConfig,
  summary: EvalSummary,
  errors: ErrorExample[],
  failedChecks: Record<string, number>,
  rejected: TuningStep[],
): string {
  const fieldLines = Object.entries(summary.perField)
    .map(
      ([f, s]) =>
        `- ${f}: ${(s!.accuracy * 100).toFixed(1)}% (${s!.correct}/${s!.scored}, ${s!.missing} missing)`,
    )
    .join("\n");
  const errorLines = errors
    .map((e) => `- ${e.field}: expected ${e.truth}, got ${e.predicted}. Context: "${e.context}"`)
    .join("\n");
  const checkLines = Object.entries(failedChecks)
    .sort((a, b) => b[1] - a[1])
    .map(([id, n]) => `- ${id}: failed on ${n} documents`)
    .join("\n");
  const rejectedLines = rejected
    .map((s) => `- v${s.candidateVersion} (${s.reason}): ${s.guidance.join(" | ")}`)
    .join("\n");
  return `You are improving the instructions for an extractor that reads UK Companies House accounts and returns JSON.

The extractor's fixed field definitions are:
${FIELD_GUIDE}

Current additional rules (version ${current.version}):
${current.guidance.length ? current.guidance.map((g, i) => `${i + 1}. ${g}`).join("\n") : "(none)"}
Current options: ${JSON.stringify(current.options)}
- repairOnValidationFailure: when deterministic accounting checks fail, the extractor is shown the failures and asked once to correct its answer.
- dropUngroundedNumbers: figures that do not appear anywhere in the document text are replaced with null.

Training-set result: ${(summary.fieldAccuracy * 100).toFixed(1)}% of fields correct over ${summary.documents} documents.
Per-field accuracy:
${fieldLines}

Accounting checks that failed:
${checkLines || "(none)"}

Examples of wrong answers (document text is flattened, " / " marks a line break):
${errorLines || "(none)"}

Previously rejected proposals (do not repeat them):
${rejectedLines || "(none)"}

Propose a revised, complete list of additional rules (at most 12, each one short and general; never mention a specific company, name or figure) and option settings that should fix the most common error patterns without breaking what already works. Return JSON: {"rationale": string, "guidance": string[], "options": {"repairOnValidationFailure": boolean, "dropUngroundedNumbers": boolean}}.`;
}

/** Deterministic guard: guidance must be generic, never memorising a training document. */
export function sanitiseGuidance(
  guidance: string[],
  docs: LoadedDoc[],
): { kept: string[]; dropped: string[] } {
  const banned = new Set<string>();
  for (const d of docs) {
    if (typeof d.truth.companyNumber === "string") banned.add(d.truth.companyNumber.toUpperCase());
    if (typeof d.truth.companyName === "string" && d.truth.companyName.length > 6) {
      banned.add(d.truth.companyName.toUpperCase());
    }
  }
  const kept: string[] = [];
  const dropped: string[] = [];
  for (const raw of guidance) {
    const g = raw.trim().slice(0, 400);
    const upper = g.toUpperCase();
    const leaks =
      [...banned].some((b) => upper.includes(b)) || /\d{1,3},\d{3}/.test(g) || /\d{5,}/.test(g);
    if (!g || leaks) dropped.push(raw);
    else kept.push(g);
  }
  return { kept: kept.slice(0, 12), dropped };
}

export interface TuneOptions {
  iterations: number;
  /** Minimum dev-score improvement required to accept a candidate. */
  minDelta: number;
  log: Logger;
  cacheDir?: string | null;
  onStep?: (step: TuningStep, best: PromptConfig) => void;
}

function failedCheckCounts(results: DocResult[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const r of results) {
    for (const c of r.outcome.validation.checks)
      if (!c.passed) counts[c.id] = (counts[c.id] ?? 0) + 1;
  }
  return counts;
}

/**
 * Self-improving loop. Gemma reads its own training-split mistakes and proposes new rules and
 * options; a candidate is only accepted when it does not regress on train and beats the best
 * dev (held-out) score by at least minDelta. The test split is never touched here.
 */
export async function tune(
  client: LlmClient,
  baseline: PromptConfig,
  train: LoadedDoc[],
  dev: LoadedDoc[],
  opts: TuneOptions,
): Promise<TuningResult> {
  const evalOpts = (label: string) => ({ label, log: opts.log, cacheDir: opts.cacheDir });
  let best = baseline;
  let bestTrainRun = await runEval(client, best, train, evalOpts(`v${best.version} train`));
  const baselineDev = (await runEval(client, best, dev, evalOpts(`v${best.version} dev`))).summary;
  const baselineTrain = bestTrainRun.summary;
  let bestDev = baselineDev;
  const steps: TuningStep[] = [];
  let nextVersion = baseline.version + 1;

  for (let iteration = 1; iteration <= opts.iterations; iteration++) {
    const t0 = Date.now();
    const startedAt = new Date().toISOString();
    const errors = collectErrors(bestTrainRun.results, train);
    const prompt = proposalPrompt(
      best,
      bestTrainRun.summary,
      errors,
      failedCheckCounts(bestTrainRun.results),
      steps.filter((s) => !s.accepted),
    );
    opts.log.info(
      `[tune] iteration ${iteration}: asking for a proposal (${errors.length} error examples)`,
    );
    const reply = await client.chat([{ role: "user", content: prompt }], {
      format: z.toJSONSchema(ProposalSchema) as Record<string, unknown>,
      temperature: 0.4,
      seed: 1000 + iteration,
    });
    const parsed = ProposalSchema.safeParse(extractJsonObject(reply.content));
    if (!parsed.success) {
      opts.log.info(`[tune] iteration ${iteration}: unusable proposal, skipping`);
      continue;
    }
    const { kept, dropped } = sanitiseGuidance(parsed.data.guidance, train);
    const candidate = PromptConfigSchema.parse({
      version: nextVersion++,
      guidance: kept,
      options: parsed.data.options,
      notes: parsed.data.rationale.slice(0, 2000),
    });
    opts.log.info(
      `[tune] candidate v${candidate.version}: ${kept.length} rules, options ${JSON.stringify(candidate.options)}` +
        (dropped.length ? `, dropped ${dropped.length} non-generic rules` : ""),
    );
    const trainRun = await runEval(
      client,
      candidate,
      train,
      evalOpts(`v${candidate.version} train`),
    );
    const step: TuningStep = {
      iteration,
      candidateVersion: candidate.version,
      rationale: parsed.data.rationale,
      guidance: kept,
      options: candidate.options,
      droppedGuidance: dropped,
      train: trainRun.summary.fieldAccuracy,
      dev: null,
      accepted: false,
      reason: "",
      startedAt,
      seconds: 0,
    };
    if (trainRun.summary.fieldAccuracy < bestTrainRun.summary.fieldAccuracy) {
      step.reason = `train regressed ${bestTrainRun.summary.fieldAccuracy} -> ${trainRun.summary.fieldAccuracy}`;
    } else {
      const devRun = await runEval(client, candidate, dev, evalOpts(`v${candidate.version} dev`));
      step.dev = devRun.summary.fieldAccuracy;
      if (devRun.summary.fieldAccuracy >= bestDev.fieldAccuracy + opts.minDelta) {
        step.accepted = true;
        step.reason = `dev improved ${bestDev.fieldAccuracy} -> ${devRun.summary.fieldAccuracy}`;
        best = candidate;
        bestTrainRun = trainRun;
        bestDev = devRun.summary;
      } else {
        step.reason = `dev did not improve enough (${bestDev.fieldAccuracy} -> ${devRun.summary.fieldAccuracy}, need +${opts.minDelta})`;
      }
    }
    step.seconds = Math.round((Date.now() - t0) / 1000);
    steps.push(step);
    opts.log.info(
      `[tune] iteration ${iteration}: ${step.accepted ? "ACCEPTED" : "rejected"} - ${step.reason}`,
    );
    opts.onStep?.(step, best);
  }

  return {
    baseline,
    best,
    baselineTrain,
    baselineDev,
    bestTrain: bestTrainRun.summary,
    bestDev,
    steps,
  };
}
