import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, "..");

export const PATHS = {
  root: ROOT,
  cache: path.join(ROOT, "data", "cache"),
  raw: path.join(ROOT, "data", "raw"),
  runs: path.join(ROOT, "data", "runs"),
  manifest: path.join(ROOT, "data", "sample-manifest.json"),
  prompts: path.join(ROOT, "prompts"),
  reports: path.join(ROOT, "reports"),
};

export const OLLAMA = {
  url: process.env.OLLAMA_URL ?? "http://127.0.0.1:11434",
  model: process.env.UKFX_MODEL ?? "gemma4:31b",
  numCtx: Number(process.env.UKFX_NUM_CTX ?? 8192),
  timeoutMs: Number(process.env.UKFX_TIMEOUT_MS ?? 600_000),
};

export const SAMPLE_DEFAULTS = {
  /** A single fixed daily bulk file keeps the sample reproducible. */
  bulkDate: "2026-10-02",
  seed: "ukfx-2026",
  size: 100,
  split: { train: 30, dev: 30, test: 40 },
  /** Documents whose rendered text exceeds this are skipped so prompts fit in num_ctx 8192. */
  maxTextChars: 14_000,
};
