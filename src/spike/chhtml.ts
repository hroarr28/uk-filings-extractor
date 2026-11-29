import { Parser } from "htmlparser2";

export interface FilingItem {
  transactionId: string;
  filedOn: string; // as shown, e.g. "01 Oct 2026"
  type: string; // e.g. AA
  description: string;
  periodEnd: string | null; // ISO date parsed from "made up to ..."
  pages: number | null;
  hasPdf: boolean;
  /** True when Companies House also offers the filing as iXBRL. */
  hasIxbrl: boolean;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export function parseMadeUpTo(description: string): string | null {
  const m = /made up to (\d{1,2}) ([A-Za-z]+) (\d{4})/i.exec(description);
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase());
  if (mon < 0) return null;
  return `${m[3]}-${String(mon + 1).padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
}

/** Parse the filing-history table on a Companies House company page (no API key needed). */
export function parseFilingHistory(html: string): FilingItem[] {
  const items: FilingItem[] = [];
  let row: { cells: string[]; links: string[]; pages: number | null } | null = null;
  let cell = -1;
  const parser = new Parser({
    onopentag(name, attrs) {
      if (name === "tr") {
        row = { cells: [], links: [], pages: null };
        cell = -1;
      } else if (row && name === "td") {
        cell++;
        row.cells[cell] = "";
      } else if (row && name === "a" && attrs.href?.includes("/filing-history/")) {
        row.links.push(attrs.href);
      }
    },
    ontext(text) {
      if (row && cell >= 0) row.cells[cell] = (row.cells[cell] ?? "") + text;
    },
    onclosetag(name) {
      if (name !== "tr" || !row) return;
      const r = row;
      row = null;
      const pdf = r.links.find((l) => /format=pdf/.test(l));
      if (!pdf || r.cells.length < 3) return;
      const id = /filing-history\/([^/]+)\/document/.exec(pdf)?.[1];
      if (!id) return;
      const clean = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
      const desc = clean(r.cells[2]).replace(/\s*-?\s*link opens in a new window.*$/i, "");
      const pagesMatch = /\((\d+) pages?\)/.exec(clean(r.cells[3]));
      items.push({
        transactionId: id,
        filedOn: clean(r.cells[0]),
        type: clean(r.cells[1]),
        description: desc.replace(/\s*View PDF.*$/i, ""),
        periodEnd: parseMadeUpTo(desc),
        pages: pagesMatch ? Number(pagesMatch[1]) : null,
        hasPdf: true,
        hasIxbrl: r.links.some((l) => /format=xhtml/.test(l)),
      });
    },
  });
  parser.write(html);
  parser.end();
  return items;
}

export function accountsItems(items: FilingItem[]): FilingItem[] {
  return items.filter((i) => i.type === "AA" && i.periodEnd !== null);
}

/** The accounts filing for a given balance-sheet date, preferring the earliest filed. */
export function findAccountsFor(items: FilingItem[], periodEnd: string): FilingItem | undefined {
  return accountsItems(items)
    .filter((i) => i.periodEnd === periodEnd)
    .at(-1); // table is newest first; the last match is the original filing
}
