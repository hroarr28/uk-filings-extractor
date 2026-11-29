import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { PATHS, SAMPLE_DEFAULTS } from "../config.js";
import { parseIxbrl } from "../ixbrl/parse.js";
import { deriveTruth, parseFilingName } from "../ixbrl/truth.js";
import type { Logger } from "../log.js";
import {
  assignSplits,
  countMoneyFields,
  isEligible,
  seededOrder,
  type SampleManifest,
} from "./sample.js";

export const BULK_BASE = "https://download.companieshouse.gov.uk";

export function bulkUrl(date: string): string {
  return `${BULK_BASE}/Accounts_Bulk_Data-${date}.zip`;
}

async function download(url: string, dest: string, log: Logger): Promise<void> {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    log.info(`cached: ${dest}`);
    return;
  }
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  log.info(`downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: ${res.status} ${url}`);
  const tmp = `${dest}.part`;
  await pipeline(
    Readable.fromWeb(res.body as import("node:stream/web").ReadableStream),
    fs.createWriteStream(tmp),
  );
  fs.renameSync(tmp, dest);
  log.info(`saved ${dest} (${(fs.statSync(dest).size / 1e6).toFixed(1)} MB)`);
}

export function listZip(zip: string): string[] {
  const out = execFileSync("unzip", ["-Z1", zip], { maxBuffer: 64 * 1024 * 1024 }).toString();
  return out
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function readZipEntry(zip: string, entry: string): string {
  return execFileSync("unzip", ["-p", zip, entry], { maxBuffer: 64 * 1024 * 1024 }).toString(
    "utf8",
  );
}

export interface FetchOptions {
  bulkDate?: string;
  seed?: string;
  size?: number;
  split?: { train: number; dev: number; test: number };
  maxTextChars?: number;
  /** Use a local zip (for example a Companies House monthly archive) instead of downloading. */
  zip?: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Download one daily Accounts Data Product file, then pick a reproducible, seeded sample of
 * eligible small/micro filings and copy them into data/raw/. Writes data/sample-manifest.json.
 */
export async function fetchSample(opts: FetchOptions, log: Logger): Promise<SampleManifest> {
  const bulkDate = opts.bulkDate ?? SAMPLE_DEFAULTS.bulkDate;
  const seed = opts.seed ?? SAMPLE_DEFAULTS.seed;
  const split = opts.split ?? SAMPLE_DEFAULTS.split;
  const size = opts.size ?? split.train + split.dev + split.test;
  const maxTextChars = opts.maxTextChars ?? SAMPLE_DEFAULTS.maxTextChars;
  if (split.train + split.dev + split.test !== size) {
    throw new Error(`split sizes must add up to ${size}`);
  }
  const zip = opts.zip ?? path.join(PATHS.cache, `Accounts_Bulk_Data-${bulkDate}.zip`);
  if (!opts.zip) await download(bulkUrl(bulkDate), zip, log);

  const names = listZip(zip).filter(
    (n) => /\.html?$/i.test(n) && !/_revised/i.test(n) && parseFilingName(n) !== null,
  );
  log.info(`${names.length} iXBRL filings in bulk file`);
  const ordered = seededOrder(names, seed);
  const chosen: {
    file: string;
    textChars: number;
    truthFields: number;
    sha256: string;
    id: { companyNumber: string; periodEnd: string };
  }[] = [];
  const reasons: Record<string, number> = {};
  let scanned = 0;
  fs.mkdirSync(PATHS.raw, { recursive: true });
  for (const name of ordered) {
    if (chosen.length >= size) break;
    scanned++;
    const html = readZipEntry(zip, name);
    const id = parseFilingName(name)!;
    const parsed = parseIxbrl(html);
    const truth = deriveTruth(parsed, id);
    const ok = isEligible(parsed, truth, maxTextChars);
    if (!ok.ok) {
      reasons[ok.reason!] = (reasons[ok.reason!] ?? 0) + 1;
      continue;
    }
    fs.writeFileSync(path.join(PATHS.raw, path.basename(name)), html);
    chosen.push({
      file: path.basename(name),
      textChars: parsed.text.length,
      truthFields: countMoneyFields(truth.truth),
      sha256: sha256(html),
      id,
    });
  }
  log.info(`scanned ${scanned}, kept ${chosen.length}, skipped ${JSON.stringify(reasons)}`);
  if (chosen.length < size) throw new Error(`only found ${chosen.length} eligible filings`);

  const splits = assignSplits(
    chosen.map((c) => c.file),
    split,
  );
  const manifest: SampleManifest = {
    source: bulkUrl(bulkDate),
    bulkDate,
    seed,
    maxTextChars,
    createdAt: new Date().toISOString(),
    candidatesScanned: scanned,
    entries: chosen.map((c, i) => ({
      file: c.file,
      companyNumber: c.id.companyNumber,
      periodEnd: c.id.periodEnd,
      split: splits[i]!.split,
      textChars: c.textChars,
      truthFields: c.truthFields,
      sha256: c.sha256,
    })),
  };
  fs.writeFileSync(PATHS.manifest, JSON.stringify(manifest, null, 2) + "\n");
  log.info(`wrote ${PATHS.manifest}`);
  return manifest;
}

export function loadManifest(file = PATHS.manifest): SampleManifest {
  if (!fs.existsSync(file)) throw new Error(`no manifest at ${file}; run fetch-sample first`);
  return JSON.parse(fs.readFileSync(file, "utf8")) as SampleManifest;
}

/**
 * Re-create data/raw/ from an existing manifest, taking the exact files it lists from any zip
 * that contains them (the daily file, or the monthly archive once the daily file has expired).
 * Every file is checked against the sha256 recorded in the manifest.
 */
export async function restoreFromManifest(
  manifest: SampleManifest,
  opts: { zip?: string },
  log: Logger,
): Promise<number> {
  const zip = opts.zip ?? path.join(PATHS.cache, `Accounts_Bulk_Data-${manifest.bulkDate}.zip`);
  if (!opts.zip) await download(manifest.source, zip, log);
  const available = new Map(listZip(zip).map((n) => [path.basename(n), n]));
  fs.mkdirSync(PATHS.raw, { recursive: true });
  let restored = 0;
  for (const e of manifest.entries) {
    const entry = available.get(e.file);
    if (!entry) throw new Error(`${e.file} is not in ${zip}`);
    const html = readZipEntry(zip, entry);
    if (sha256(html) !== e.sha256) throw new Error(`checksum mismatch for ${e.file}`);
    fs.writeFileSync(path.join(PATHS.raw, e.file), html);
    restored++;
  }
  log.info(`restored ${restored} filings from ${zip}, all checksums match`);
  return restored;
}
