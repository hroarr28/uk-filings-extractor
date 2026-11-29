import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../config.js";
import { createLogger } from "../log.js";
import { OllamaClient } from "../gemma/client.js";
import { PromptConfigSchema } from "../schema.js";
import { findCandidates, SPIKE_DIR } from "./candidates.js";
import { loadPrepared, prepare } from "./prepare.js";
import { runCondition, type Mode, type PageMode } from "./run.js";

export interface SpikeArgs {
  zip?: string;
  seed?: string;
  want?: string;
  maxQueries?: string;
  gapMs?: string;
  model?: string;
  mode?: string;
  pages?: string;
  label?: string;
}

function writePid(name: string): void {
  const pidFile = path.join(PATHS.root, "data", `${name}.pid`);
  fs.writeFileSync(pidFile, String(process.pid));
  const cleanup = () => {
    try {
      fs.unlinkSync(pidFile);
    } catch {
      /* already gone */
    }
  };
  process.on("exit", cleanup);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(130));
}

export async function runSpike(command: string, args: SpikeArgs): Promise<boolean> {
  switch (command) {
    case "spike-find": {
      const log = createLogger(path.join(PATHS.root, "data", "spike-find.log"));
      writePid("spike-find");
      const zip = args.zip ?? path.join(PATHS.cache, "Accounts_Bulk_Data-2026-10-02.zip");
      await findCandidates({
        zip,
        seed: args.seed ?? "ukfx-spike",
        want: Number(args.want ?? 12),
        maxQueries: Number(args.maxQueries ?? 400),
        minGapMs: Number(args.gapMs ?? 2500),
        log,
      });
      fs.mkdirSync(SPIKE_DIR, { recursive: true });
      return true;
    }
    case "spike-prepare": {
      const log = createLogger(path.join(PATHS.root, "data", "spike-prepare.log"));
      writePid("spike-prepare");
      const zip = args.zip ?? path.join(PATHS.cache, "Accounts_Bulk_Data-2026-10-02.zip");
      await prepare(zip, Number(args.gapMs ?? 2500), log);
      return true;
    }
    case "spike-run": {
      const log = createLogger(path.join(PATHS.root, "data", "spike-run.log"));
      writePid("spike-run");
      const mode = (args.mode ?? "vision") as Mode;
      const model = args.model ?? "gemma4:31b";
      const pages = (args.pages ?? "multi") as PageMode;
      const label = args.label ?? `${model.replace(/[^a-z0-9]+/gi, "-")}-${mode}-${pages}`;
      const config = PromptConfigSchema.parse(
        JSON.parse(fs.readFileSync(path.join(PATHS.prompts, "baseline.json"), "utf8")),
      );
      const items = loadPrepared().filter((p) => !p.hasTextLayer);
      log.info(`spike-run ${label}: ${items.length} scanned documents`);
      const { summary } = await runCondition(
        new OllamaClient({ model }),
        config,
        { model, mode, pages, label },
        items,
        log,
      );
      log.info(`done ${label}: ${JSON.stringify(summary)}`);
      return true;
    }
    default:
      return false;
  }
}
