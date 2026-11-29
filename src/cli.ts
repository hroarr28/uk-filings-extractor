#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { PATHS } from "./config.js";
import { fetchSample, loadManifest, restoreFromManifest } from "./data/fetch.js";
import type { Split } from "./data/sample.js";
import { loadDoc, publicDocRows, runEval, type LoadedDoc } from "./eval/run.js";
import { extractFromText } from "./extract/extract.js";
import { OllamaClient } from "./gemma/client.js";
import { parseIxbrl } from "./ixbrl/parse.js";
import { createLogger } from "./log.js";
import { writeReports, type BenchmarkReport } from "./report/report.js";
import { PromptConfigSchema, type PromptConfig } from "./schema.js";
import { runSpike } from "./spike/cli.js";
import { tune } from "./tune/tune.js";

const USAGE = `ukfx <command> [options]

Commands:
  fetch-sample [--date YYYY-MM-DD] [--seed s] [--zip path]
                                                download one bulk file and pick the seeded sample
  fetch-sample --pinned [--zip path]            restore the exact files in data/sample-manifest.json
  extract <file.html|file.txt> [--config path]  extract one filing and print JSON + checks
  eval [--split train|dev|test|all] [--config path] [--label name]
  tune [--iterations n] [--min-delta d]          self-improving prompt loop (train -> dev gate)
  benchmark [--iterations n] [--min-delta d]     baseline on all splits, tune, then held-out test

Scanned-accounts experiment (needs tesseract and poppler; see reports/SPIKE.md):
  spike-find [--want n] [--max-queries n] [--gap-ms ms]   find PDF-only filings followed by an iXBRL year
  spike-prepare                                           download PDFs, OCR, choose pages
  spike-run [--model m] [--mode vision|ocr] [--pages single|multi] [--label name]
`;

function loadConfig(file?: string): PromptConfig {
  const p = file ?? path.join(PATHS.prompts, "baseline.json");
  return PromptConfigSchema.parse(JSON.parse(fs.readFileSync(p, "utf8")));
}

function loadSplit(splits: Split[]): LoadedDoc[] {
  const manifest = loadManifest();
  return manifest.entries.filter((e) => splits.includes(e.split)).map((e) => loadDoc(e));
}

function writePid(name: string): void {
  fs.mkdirSync(path.join(PATHS.root, "data"), { recursive: true });
  const pidFile = path.join(PATHS.root, "data", `${name}.pid`);
  fs.writeFileSync(pidFile, String(process.pid));
  process.on("exit", () => {
    try {
      fs.unlinkSync(pidFile);
    } catch {
      /* already gone */
    }
  });
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => process.exit(130));
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      date: { type: "string" },
      seed: { type: "string" },
      zip: { type: "string" },
      pinned: { type: "boolean" },
      config: { type: "string" },
      split: { type: "string" },
      label: { type: "string" },
      iterations: { type: "string" },
      "min-delta": { type: "string" },
      want: { type: "string" },
      "max-queries": { type: "string" },
      "gap-ms": { type: "string" },
      model: { type: "string" },
      mode: { type: "string" },
      pages: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, arg] = positionals;
  if (!command || values.help) {
    console.log(USAGE);
    return;
  }

  switch (command) {
    case "fetch-sample": {
      const log = createLogger(path.join(PATHS.root, "data", "fetch.log"));
      if (values.pinned) {
        await restoreFromManifest(loadManifest(), { zip: values.zip }, log);
        return;
      }
      const m = await fetchSample(
        { bulkDate: values.date, seed: values.seed, zip: values.zip },
        log,
      );
      console.log(`sample of ${m.entries.length} filings written to ${PATHS.raw}`);
      return;
    }
    case "extract": {
      if (!arg) throw new Error("extract needs a file");
      const raw = fs.readFileSync(arg, "utf8");
      const text = /\.x?html?$/i.test(arg) ? parseIxbrl(raw).text : raw;
      const outcome = await extractFromText(new OllamaClient(), loadConfig(values.config), text);
      console.log(
        JSON.stringify(
          {
            extraction: outcome.extraction,
            validation: outcome.validation,
            repaired: outcome.repaired,
            seconds: outcome.durationMs / 1000,
          },
          null,
          2,
        ),
      );
      return;
    }
    case "eval": {
      const split = (values.split ?? "test") as Split | "all";
      const splits: Split[] = split === "all" ? ["train", "dev", "test"] : [split];
      const config = loadConfig(values.config);
      const label = values.label ?? `v${config.version}-${split}`;
      const log = createLogger(path.join(PATHS.root, "data", "eval.log"));
      writePid("eval");
      const { summary, results } = await runEval(new OllamaClient(), config, loadSplit(splits), {
        label,
        log,
      });
      fs.mkdirSync(PATHS.reports, { recursive: true });
      const out = path.join(PATHS.reports, `eval-${label}.json`);
      fs.writeFileSync(
        out,
        JSON.stringify({ summary, documents: publicDocRows(results) }, null, 2) + "\n",
      );
      log.info(
        `field accuracy ${summary.fieldAccuracy}, validator pass ${summary.validatorPassRate}; wrote ${out}`,
      );
      return;
    }
    case "tune":
    case "benchmark": {
      const iterations = Number(values.iterations ?? 4);
      const minDelta = Number(values["min-delta"] ?? 0.005);
      const log = createLogger(path.join(PATHS.root, "data", `${command}.log`));
      writePid(command);
      const client = new OllamaClient();
      const manifest = loadManifest();
      const baseline = loadConfig(values.config);
      const durations: Record<string, number> = {};
      const t0 = Date.now();
      log.info(`${command}: model ${client.model}, ${iterations} iterations, minDelta ${minDelta}`);
      const train = loadSplit(["train"]);
      const dev = loadSplit(["dev"]);
      const result = await tune(client, baseline, train, dev, {
        iterations,
        minDelta,
        log,
        onStep: (_step, best) => {
          fs.writeFileSync(
            path.join(PATHS.prompts, "tuned.json"),
            JSON.stringify(best, null, 2) + "\n",
          );
        },
      });
      fs.writeFileSync(
        path.join(PATHS.prompts, "tuned.json"),
        JSON.stringify(result.best, null, 2) + "\n",
      );
      durations["baseline + tuning (train/dev)"] = Math.round((Date.now() - t0) / 1000);
      fs.mkdirSync(PATHS.reports, { recursive: true });
      fs.writeFileSync(
        path.join(PATHS.reports, "tuning.json"),
        JSON.stringify(result, null, 2) + "\n",
      );
      if (command === "tune") return;

      const test = loadSplit(["test"]);
      const t1 = Date.now();
      const baseTest = await runEval(client, baseline, test, { label: "baseline test", log });
      durations["baseline test"] = Math.round((Date.now() - t1) / 1000);
      const t2 = Date.now();
      const tunedTest = await runEval(client, result.best, test, {
        label: `v${result.best.version} test`,
        log,
      });
      durations["tuned test"] = Math.round((Date.now() - t2) / 1000);
      durations["total wall clock"] = Math.round((Date.now() - t0) / 1000);
      const report: BenchmarkReport = {
        generatedAt: new Date().toISOString(),
        model: client.model,
        sample: {
          source: manifest.source,
          bulkDate: manifest.bulkDate,
          seed: manifest.seed,
          train: train.length,
          dev: dev.length,
          test: test.length,
        },
        baseline: { train: result.baselineTrain, dev: result.baselineDev, test: baseTest.summary },
        tuned: {
          version: result.best.version,
          guidance: result.best.guidance,
          options: result.best.options,
          dev: result.bestDev,
          test: tunedTest.summary,
        },
        tuning: result.steps,
        durations,
      };
      writeReports(PATHS.reports, report);
      fs.writeFileSync(
        path.join(PATHS.reports, "test-documents.json"),
        JSON.stringify(
          { baseline: publicDocRows(baseTest.results), tuned: publicDocRows(tunedTest.results) },
          null,
          2,
        ) + "\n",
      );
      log.info(
        `benchmark done: test field accuracy baseline ${baseTest.summary.fieldAccuracy} -> tuned ${tunedTest.summary.fieldAccuracy}`,
      );
      return;
    }
    default:
      if (
        await runSpike(command, {
          zip: values.zip,
          seed: values.seed,
          want: values.want,
          maxQueries: values["max-queries"],
          gapMs: values["gap-ms"],
          model: values.model,
          mode: values.mode,
          pages: values.pages,
          label: values.label,
        })
      )
        return;
      console.log(USAGE);
      process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack : err);
  process.exitCode = 1;
});
