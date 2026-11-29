import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PATHS } from "../config.js";
import { listZip } from "../data/fetch.js";
import { seededOrder } from "../data/sample.js";
import { parseIxbrl } from "../ixbrl/parse.js";
import { parseFilingName } from "../ixbrl/truth.js";
import type { Logger } from "../log.js";
import type { GroundTruth } from "../schema.js";
import { accountsItems, parseFilingHistory, type FilingItem } from "./chhtml.js";
import { comparativeTruth } from "./truth.js";
import { PoliteFetcher, documentUrl, filingHistoryUrl } from "./web.js";

export const SPIKE_DIR = path.join(PATHS.root, "data", "spike");

export interface Candidate {
  companyNumber: string;
  idHash: string;
  nextFile: string; // bulk-file name the company number was drawn from
  nextSha256: string; // sha256 of the year N+1 iXBRL document used for truth
  nextPeriodEnd: string;
  priorPeriodEnd: string;
  paper: FilingItem; // year N filing (no iXBRL offered)
  next: FilingItem; // year N+1 filing
  truth: GroundTruth;
  excluded: string | null;
}

export const idHash = (companyNumber: string) =>
  createHash("sha256").update(`ukfx-spike:${companyNumber}`).digest("hex").slice(0, 12);

const dayDiff = (a: string, b: string) => (Date.parse(a) - Date.parse(b)) / 86_400_000;

/**
 * Find the most recent pair of consecutive accounts filings where year N has no iXBRL
 * (PDF image only) and year N+1 does. Year N+1's comparative column then gives truth for year N.
 */
export function findPair(items: FilingItem[]): { n: FilingItem; next: FilingItem } | undefined {
  const acc = accountsItems(items); // newest first
  for (const next of acc) {
    if (!next.hasIxbrl) continue;
    const n = acc.find((i) => {
      const d = dayDiff(next.periodEnd!, i.periodEnd!);
      return d >= 300 && d <= 430 && !i.hasIxbrl;
    });
    if (n) return { n, next };
  }
  return undefined;
}

export interface FindOptions {
  zip: string;
  seed: string;
  want: number;
  maxQueries: number;
  minGapMs: number;
  log: Logger;
}

export async function findCandidates(opts: FindOptions): Promise<Candidate[]> {
  // Companies registered before about 2014 (numbers below 09000000) are the ones with PDF-only history.
  const names = listZip(opts.zip).filter(
    (n) => /\.html?$/i.test(n) && !/_revised/i.test(n) && /_0[0-8]\d{6}_\d{8}\.html?$/i.test(n),
  );
  const ordered = seededOrder(names, opts.seed);
  const fetcher = new PoliteFetcher(opts.minGapMs);
  const out: Candidate[] = [];
  const outFile = path.join(SPIKE_DIR, "candidates.json");
  fs.mkdirSync(SPIKE_DIR, { recursive: true });
  let queried = 0;
  let paperSeen = 0;
  for (const name of ordered) {
    if (out.length >= opts.want || queried >= opts.maxQueries) break;
    const id = parseFilingName(name)!;
    queried++;
    let items: FilingItem[];
    try {
      items = parseFilingHistory(await fetcher.text(filingHistoryUrl(id.companyNumber)));
    } catch (err) {
      opts.log.info(`[find] ${queried} ${id.companyNumber}: ${(err as Error).message}`);
      if (/429/.test((err as Error).message)) break;
      continue;
    }
    if (queried % 20 === 0) {
      opts.log.info(
        `[find] queried ${queried}/${opts.maxQueries}, paper-filed prior year ${paperSeen}, usable ${out.length}`,
      );
    }
    const pair = findPair(items);
    if (!pair) continue;
    const prev = pair.n;
    const next = pair.next;
    paperSeen++;
    let html: string;
    try {
      html = await fetcher.text(documentUrl(id.companyNumber, next.transactionId, "xhtml"));
    } catch (err) {
      opts.log.info(`[find] ${id.companyNumber}: iXBRL fetch failed: ${(err as Error).message}`);
      continue;
    }
    const parsed = parseIxbrl(html);
    const ct = comparativeTruth(parsed, id.companyNumber, next.periodEnd!);
    const fields = ct ? Object.keys(ct.truth).length : 0;
    opts.log.info(
      `[find] ${queried}/${opts.maxQueries} PDF-only year with iXBRL follow-on found (#${paperSeen}): ${prev.description.replace(/ made up to.*/, "")}, ${prev.pages ?? "?"} pages, truth fields ${fields}, excluded=${ct?.excluded ?? "n/a"}`,
    );
    if (!ct || ct.excluded || fields < 5) continue;
    if (ct.priorPeriodEnd !== prev.periodEnd) continue; // comparative date must match the PDF-only year
    if ((prev.pages ?? 99) > 14) continue;
    out.push({
      companyNumber: id.companyNumber,
      idHash: idHash(id.companyNumber),
      nextFile: name,
      nextSha256: createHash("sha256").update(html).digest("hex"),
      nextPeriodEnd: next.periodEnd!,
      priorPeriodEnd: ct.priorPeriodEnd,
      paper: prev,
      next,
      truth: ct.truth,
      excluded: null,
    });
    fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2));
  opts.log.info(
    `[find] done: queried ${queried}, paper-filed prior year ${paperSeen}, usable candidates ${out.length}`,
  );
  return out;
}
