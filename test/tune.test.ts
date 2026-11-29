import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assignSplits, seededOrder } from "../src/data/sample.js";
import { loadDoc, runEval, summarise } from "../src/eval/run.js";
import { silentLogger } from "../src/log.js";
import { renderHtml, renderMarkdown, type BenchmarkReport } from "../src/report/report.js";
import type { PromptConfig } from "../src/schema.js";
import { contextSnippet, sanitiseGuidance, tune } from "../src/tune/tune.js";
import { FakeClient, GOOD } from "./helpers.js";

const FIXTURES = path.join(import.meta.dirname, "fixtures");
const doc = loadDoc({ file: "Prod223_0000_01234567_20260331.html", split: "train" }, FIXTURES);
const BASE: PromptConfig = {
  version: 0,
  guidance: [],
  options: { repairOnValidationFailure: false, dropUngroundedNumbers: false },
};
const RULE = "Read the current-year column, which is the first figure after each label.";

/** Fake Gemma: answers wrongly until the prompt contains RULE, and proposes RULE when asked. */
function scripted() {
  return new FakeClient((messages) => {
    const all = messages.map((m) => m.content).join("\n");
    if (all.includes("You are improving the instructions")) {
      return JSON.stringify({
        rationale: "prior-year column confusion",
        guidance: [RULE, "Example Widgets Limited always has 30,000 net assets."],
        options: { repairOnValidationFailure: false, dropUngroundedNumbers: false },
      });
    }
    const right = all.includes(RULE);
    return JSON.stringify(
      right ? GOOD : { ...GOOD, fixedAssets: 10000, totalAssetsLessCurrentLiabilities: 28000 },
    );
  });
}

describe("sampling", () => {
  it("is deterministic for a seed and changes with it", () => {
    const names = Array.from({ length: 20 }, (_, i) => `f${i}`);
    expect(seededOrder(names, "a")).toEqual(seededOrder([...names].reverse(), "a"));
    expect(seededOrder(names, "a")).not.toEqual(seededOrder(names, "b"));
    const s = assignSplits(["a", "b", "c", "d"], { train: 1, dev: 1, test: 2 });
    expect(s.map((x) => x.split)).toEqual(["train", "dev", "test", "test"]);
  });
});

describe("eval and tuning", () => {
  it("scores a run against iXBRL ground truth", async () => {
    const { summary, results } = await runEval(
      new FakeClient(() => JSON.stringify(GOOD)),
      BASE,
      [doc],
      {
        label: "t",
        log: silentLogger,
        cacheDir: null,
      },
    );
    expect(results[0]!.score.correct).toBe(results[0]!.score.scored);
    expect(summary.fieldAccuracy).toBe(1);
    expect(summary.validatorPassRate).toBe(1);
  });

  it("caches outcomes by model, prompt and text", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ukfx-"));
    const client = new FakeClient(() => JSON.stringify(GOOD));
    await runEval(client, BASE, [doc], { label: "a", log: silentLogger, cacheDir: dir });
    const second = await runEval(client, BASE, [doc], {
      label: "b",
      log: silentLogger,
      cacheDir: dir,
    });
    expect(client.calls.length).toBe(1);
    expect(second.results[0]!.cached).toBe(true);
  });

  it("accepts a proposal only when it improves the held-out dev score, and strips non-generic rules", async () => {
    const devDoc = { ...doc, split: "dev" as const };
    const result = await tune(scripted(), BASE, [doc], [devDoc], {
      iterations: 2,
      minDelta: 0.001,
      log: silentLogger,
      cacheDir: null,
    });
    expect(result.steps[0]!.accepted).toBe(true);
    expect(result.best.guidance).toEqual([RULE]);
    expect(result.steps[0]!.droppedGuidance).toHaveLength(1);
    expect(result.bestDev.fieldAccuracy).toBeGreaterThan(result.baselineDev.fieldAccuracy);
    // Second identical proposal cannot beat itself, so it is rejected.
    expect(result.steps[1]!.accepted).toBe(false);
    expect(result.best.version).toBe(1);
  });

  it("finds context around a true value", () => {
    expect(contextSnippet("Fixed assets | 12,500 | 10,000", 12500, 20)).toContain("Fixed assets");
    expect(sanitiseGuidance(["Use 01234567", "Be careful"], [doc]).kept).toEqual(["Be careful"]);
  });

  it("renders markdown and html reports", () => {
    const s = summarise("x", "gemma-fake", BASE, [], 0);
    const r: BenchmarkReport = {
      generatedAt: "2026-01-01T00:00:00Z",
      model: "gemma-fake",
      sample: { source: "s", bulkDate: "2026-10-02", seed: "x", train: 1, dev: 1, test: 1 },
      baseline: { train: s, dev: s, test: s },
      tuned: { version: 0, guidance: [], options: {}, dev: s, test: s },
      tuning: [],
      durations: { total: 60 },
    };
    expect(renderMarkdown(r)).toContain("Held-out test split");
    expect(renderHtml(r)).toContain("<table>");
  });
});
