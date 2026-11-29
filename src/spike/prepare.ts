import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { readZipEntry } from "../data/fetch.js";
import type { Logger } from "../log.js";
import type { GroundTruth } from "../schema.js";
import { SPIKE_DIR, type Candidate } from "./candidates.js";
import { balanceSheetScore, selectPages, type PageRole } from "./pages.js";
import { ocrImage, pdfHasTextLayer, pdfPageCount, renderPage } from "./render.js";
import { PoliteFetcher, documentUrl } from "./web.js";

export const VISION_DPI = 150;
export const OCR_DPI = 300;
const SCAN_DPI = 200; // used once per page to choose which pages to send

export interface Prepared {
  idHash: string;
  accountsType: string;
  priorPeriodEnd: string;
  pdfSha256: string;
  nextSha256: string;
  pages: number;
  hasTextLayer: boolean;
  selectedPage: number; // 1-based balance-sheet page
  sentPages: number[]; // 1-based pages sent in multi-page mode, in document order
  roles: Record<string, PageRole>;
  pageScores: number[];
  images: Record<string, string>; // page -> png path at VISION_DPI (sent pages only)
  ocrText: Record<string, string>; // page -> text path at OCR_DPI (sent pages only)
  allOcrPath: string; // JSON array of OCR text for every page (for failure analysis)
  truth: GroundTruth;
}

export const preparedPath = path.join(SPIKE_DIR, "prepared.json");

export function loadCandidates(): Candidate[] {
  return JSON.parse(
    fs.readFileSync(path.join(SPIKE_DIR, "candidates.json"), "utf8"),
  ) as Candidate[];
}

export function loadPrepared(): Prepared[] {
  return JSON.parse(fs.readFileSync(preparedPath, "utf8")) as Prepared[];
}

export async function prepare(zip: string, minGapMs: number, log: Logger): Promise<Prepared[]> {
  const fetcher = new PoliteFetcher(minGapMs);
  const out: Prepared[] = [];
  for (const c of loadCandidates()) {
    const dir = path.join(SPIKE_DIR, "docs", c.idHash);
    const pdf = path.join(dir, "accounts.pdf");
    let sha256: string;
    if (fs.existsSync(pdf)) {
      sha256 = createHash("sha256").update(fs.readFileSync(pdf)).digest("hex");
    } else {
      sha256 = (await fetcher.file(documentUrl(c.companyNumber, c.paper.transactionId, "pdf"), pdf))
        .sha256;
    }
    const pages = pdfPageCount(pdf);
    const hasTextLayer = pdfHasTextLayer(pdf);
    const nextSha256 = createHash("sha256").update(readZipEntry(zip, c.nextFile)).digest("hex");
    const base = {
      idHash: c.idHash,
      accountsType: c.paper.description.replace(/\s*made up to.*$/i, ""),
      priorPeriodEnd: c.priorPeriodEnd,
      pdfSha256: sha256,
      nextSha256,
      pages,
      hasTextLayer,
      truth: c.truth,
    };
    if (hasTextLayer) {
      out.push({
        ...base,
        selectedPage: 0,
        sentPages: [],
        roles: {},
        pageScores: [],
        images: {},
        ocrText: {},
        allOcrPath: "",
      });
      log.info(`[prepare] ${c.idHash}: has a text layer, excluded from the scanned set`);
      fs.writeFileSync(preparedPath, JSON.stringify(out, null, 2));
      continue;
    }
    const texts: string[] = [];
    for (let p = 1; p <= pages; p++) {
      const cache = path.join(dir, `ocr${SCAN_DPI}-${p}.txt`);
      if (!fs.existsSync(cache)) {
        const png = renderPage(pdf, p, SCAN_DPI, path.join(dir, `scan-${p}`));
        fs.writeFileSync(cache, ocrImage(png));
        fs.unlinkSync(png);
      }
      texts.push(fs.readFileSync(cache, "utf8"));
    }
    const allOcrPath = path.join(dir, "ocr-all.json");
    fs.writeFileSync(allOcrPath, JSON.stringify(texts));
    const selection = selectPages(texts);
    const images: Record<string, string> = {};
    const ocrText: Record<string, string> = {};
    for (const page of selection.pages) {
      images[String(page)] = renderPage(pdf, page, VISION_DPI, path.join(dir, `vis-${page}`));
      const ocrPng = renderPage(pdf, page, OCR_DPI, path.join(dir, `ocr-${page}`));
      const textPath = path.join(dir, `ocr${OCR_DPI}-${page}.txt`);
      fs.writeFileSync(textPath, ocrImage(ocrPng));
      fs.unlinkSync(ocrPng);
      ocrText[String(page)] = textPath;
    }
    out.push({
      ...base,
      selectedPage: selection.balanceSheet,
      sentPages: selection.pages,
      roles: Object.fromEntries(Object.entries(selection.roles).map(([k, v]) => [k, v])),
      pageScores: texts.map((t) => balanceSheetScore(t)),
      images,
      ocrText,
      allOcrPath,
    });
    log.info(
      `[prepare] ${c.idHash}: ${pages} pages, text layer=${hasTextLayer}, balance sheet p${selection.balanceSheet}, sending pages ${selection.pages.join(",")} (${selection.pages.map((p) => selection.roles[p]).join(",")})`,
    );
    fs.writeFileSync(preparedPath, JSON.stringify(out, null, 2));
  }
  return out;
}
