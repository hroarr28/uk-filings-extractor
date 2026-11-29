import fs from "node:fs";
import path from "node:path";
import type { EvalSummary } from "../eval/run.js";
import type { TuningStep } from "../tune/tune.js";

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;

export interface BenchmarkReport {
  generatedAt: string;
  model: string;
  sample: {
    source: string;
    bulkDate: string;
    seed: string;
    train: number;
    dev: number;
    test: number;
  };
  baseline: { train: EvalSummary; dev: EvalSummary; test: EvalSummary };
  tuned: {
    version: number;
    guidance: string[];
    options: Record<string, boolean>;
    dev: EvalSummary;
    test: EvalSummary;
  };
  tuning: TuningStep[];
  durations: Record<string, number>;
}

function headline(rows: [string, EvalSummary][]): string {
  const head = `| Run | Docs | Fields scored | Field accuracy (tolerant) | Exact field match | All fields correct (doc) | Validator pass rate | Repairs used | Mean s/doc |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|`;
  const body = rows
    .map(
      ([name, s]) =>
        `| ${name} | ${s.documents} | ${s.fieldsScored} | ${pct(s.fieldAccuracy)} | ${pct(s.exactFieldAccuracy)} | ${pct(s.documentAccuracy)} | ${pct(s.validatorPassRate)} | ${pct(s.repairRate)} | ${s.meanSecondsPerDoc} |`,
    )
    .join("\n");
  return `${head}\n${body}`;
}

function perFieldTable(a: EvalSummary, b: EvalSummary): string {
  const fields = Object.keys(a.perField) as (keyof EvalSummary["perField"])[];
  const lines = fields.map((f) => {
    const x = a.perField[f]!;
    const y = b.perField[f];
    return `| ${f} | ${x.scored} | ${pct(x.accuracy)} | ${y ? pct(y.accuracy) : "-"} |`;
  });
  return `| Field | Scored (test) | Baseline | Tuned |\n|---|---:|---:|---:|\n${lines.join("\n")}`;
}

export function renderMarkdown(r: BenchmarkReport): string {
  const steps = r.tuning
    .map(
      (s) =>
        `| ${s.iteration} | v${s.candidateVersion} | ${pct(s.train)} | ${s.dev === null ? "-" : pct(s.dev)} | ${s.accepted ? "accepted" : "rejected"} | ${s.reason} |`,
    )
    .join("\n");
  const mins = (s: number) => `${(s / 60).toFixed(1)} min`;
  return `# Results

Generated ${r.generatedAt} with \`${r.model}\` running locally through Ollama.

Sample: ${r.sample.train + r.sample.dev + r.sample.test} filings from the Companies House Accounts Data Product for ${r.sample.bulkDate} (seed \`${r.sample.seed}\`), split ${r.sample.train} train / ${r.sample.dev} dev / ${r.sample.test} test. Ground truth is the iXBRL tags in each filing; the model only sees the untagged text.

## Held-out test split

${headline([
  ["Baseline (v0)", r.baseline.test],
  [`Tuned (v${r.tuned.version})`, r.tuned.test],
])}

## Per field (test split)

${perFieldTable(r.baseline.test, r.tuned.test)}

## Tuning loop

Candidates are proposed by the model from its own training-split mistakes, must not regress on train, and are accepted only if they beat the best dev score.

| Iteration | Candidate | Train | Dev | Decision | Reason |
|---:|---|---:|---:|---|---|
${steps || "| - | - | - | - | - | no iterations |"}

Baseline dev: ${pct(r.baseline.dev.fieldAccuracy)}; best dev: ${pct(r.tuned.dev.fieldAccuracy)}.

### Accepted rules (v${r.tuned.version})

${r.tuned.guidance.length ? r.tuned.guidance.map((g, i) => `${i + 1}. ${g}`).join("\n") : "(none - baseline kept)"}

Options: \`${JSON.stringify(r.tuned.options)}\`

## Durations

${Object.entries(r.durations)
  .map(([k, v]) => `- ${k}: ${mins(v)}`)
  .join("\n")}
`;
}

export function renderHtml(r: BenchmarkReport): string {
  const bars = Object.keys(r.baseline.test.perField)
    .map((f) => {
      const a = r.baseline.test.perField[f as keyof EvalSummary["perField"]]!.accuracy;
      const b = r.tuned.test.perField[f as keyof EvalSummary["perField"]]?.accuracy ?? 0;
      return `<tr><td>${f}</td><td><div class="bar base" style="width:${(a * 100).toFixed(1)}%"></div>${pct(a)}</td><td><div class="bar tuned" style="width:${(b * 100).toFixed(1)}%"></div>${pct(b)}</td></tr>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>uk-filings-extractor results</title>
<style>
body{font-family:system-ui,sans-serif;max-width:900px;margin:2rem auto;padding:0 1rem;color:#1b1f24}
table{border-collapse:collapse;width:100%}td,th{padding:.35rem .5rem;border-bottom:1px solid #e3e6ea;text-align:left;vertical-align:middle}
.bar{height:.6rem;border-radius:3px;margin-bottom:.15rem}.base{background:#9aa5b1}.tuned{background:#2f7d5b}
.kpi{display:flex;gap:1rem;margin:1rem 0}.kpi div{flex:1;background:#f4f6f8;border-radius:8px;padding:.8rem}
.kpi b{display:block;font-size:1.6rem}
</style></head><body>
<h1>uk-filings-extractor</h1>
<p>${r.model} (local) on ${r.sample.test} held-out Companies House filings. Generated ${r.generatedAt}.</p>
<div class="kpi">
<div>Baseline field accuracy<b>${pct(r.baseline.test.fieldAccuracy)}</b></div>
<div>Tuned field accuracy<b>${pct(r.tuned.test.fieldAccuracy)}</b></div>
<div>Tuned validator pass rate<b>${pct(r.tuned.test.validatorPassRate)}</b></div>
</div>
<table><thead><tr><th>Field</th><th>Baseline</th><th>Tuned v${r.tuned.version}</th></tr></thead><tbody>
${bars}
</tbody></table>
</body></html>
`;
}

export function writeReports(dir: string, r: BenchmarkReport): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "benchmark.json"), JSON.stringify(r, null, 2) + "\n");
  fs.writeFileSync(path.join(dir, "RESULTS.md"), renderMarkdown(r));
  fs.writeFileSync(path.join(dir, "index.html"), renderHtml(r));
}
