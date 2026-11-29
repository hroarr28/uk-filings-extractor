import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const WEB_BASE = "https://find-and-update.company-information.service.gov.uk";
export const USER_AGENT = "uk-filings-extractor research spike (contact via GitHub hroarr28)";

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Serial, rate-limited fetcher for the public Companies House website. */
export class PoliteFetcher {
  private last = 0;
  constructor(private readonly minGapMs = 2500) {}

  private async wait(): Promise<void> {
    const gap = this.last + this.minGapMs - Date.now();
    if (gap > 0) await sleep(gap);
    this.last = Date.now();
  }

  async text(url: string): Promise<string> {
    await this.wait();
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, redirect: "follow" });
    if (res.status === 429) throw new Error("rate limited (429): stop and retry later");
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
    return res.text();
  }

  async file(url: string, dest: string): Promise<{ sha256: string; bytes: number }> {
    await this.wait();
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT }, redirect: "follow" });
    if (res.status === 429) throw new Error("rate limited (429): stop and retry later");
    if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf);
    return { sha256: createHash("sha256").update(buf).digest("hex"), bytes: buf.length };
  }
}

export function filingHistoryUrl(companyNumber: string): string {
  return `${WEB_BASE}/company/${companyNumber}/filing-history?category=accounts`;
}

export function documentUrl(
  companyNumber: string,
  transactionId: string,
  format: "pdf" | "xhtml",
): string {
  return `${WEB_BASE}/company/${companyNumber}/filing-history/${transactionId}/document?format=${format}&download=${format === "pdf" ? 0 : 1}`;
}
