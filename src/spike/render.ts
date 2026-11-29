import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const BIN = process.env.UKFX_BREW_BIN ?? "/opt/homebrew/bin";
const tool = (name: string) => (fs.existsSync(path.join(BIN, name)) ? path.join(BIN, name) : name);

export function pdfPageCount(pdf: string): number {
  const out = execFileSync(tool("pdfinfo"), [pdf], {
    stdio: ["ignore", "pipe", "ignore"],
  }).toString();
  return Number(/Pages:\s+(\d+)/.exec(out)?.[1] ?? 0);
}

/** True when the PDF has an embedded text layer with at least a few words (it is not an image scan). */
export function pdfHasTextLayer(pdf: string): boolean {
  try {
    const out = execFileSync(tool("pdftotext"), [pdf, "-"], {
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 32 * 1024 * 1024,
    }).toString();
    return out.replace(/\s+/g, " ").trim().split(" ").length > 20;
  } catch {
    return false;
  }
}

/** Render one page (1-based) to a grey PNG and return its path. */
export function renderPage(pdf: string, page: number, dpi: number, outBase: string): string {
  fs.mkdirSync(path.dirname(outBase), { recursive: true });
  execFileSync(tool("pdftoppm"), [
    "-f",
    String(page),
    "-l",
    String(page),
    "-r",
    String(dpi),
    "-gray",
    "-png",
    "-singlefile",
    pdf,
    outBase,
  ]);
  return `${outBase}.png`;
}

/** Non-LLM OCR baseline and page finder. */
export function ocrImage(png: string): string {
  return execFileSync(tool("tesseract"), [png, "stdout", "--psm", "6"], {
    stdio: ["ignore", "pipe", "ignore"],
    maxBuffer: 16 * 1024 * 1024,
  }).toString();
}
