import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseIxbrl } from "../src/ixbrl/parse.js";
import { findPair } from "../src/spike/candidates.js";
import {
  findAccountsFor,
  parseFilingHistory,
  parseMadeUpTo,
  type FilingItem,
} from "../src/spike/chhtml.js";
import { classifyFailure, valueInText } from "../src/spike/classify.js";
import {
  COMPANY_NUMBER_LABEL,
  balanceSheetScore,
  employeesScore,
  profitAndLossScore,
  selectBalanceSheetPage,
  selectPages,
} from "../src/spike/pages.js";
import { joinPageText, summarisePages, type PageResult } from "../src/spike/run.js";
import { comparativeTruth, priorPeriodEnd } from "../src/spike/truth.js";
import { documentUrl } from "../src/spike/web.js";

const ixbrlHtml = fs.readFileSync(
  path.join(import.meta.dirname, "fixtures", "Prod223_0000_01234567_20260331.html"),
  "utf8",
);

const row = (id: string, type: string, desc: string, ixbrl: boolean) => `
<tr class="job-name">
  <td>01 Oct 2020</td><td>${type}</td>
  <td>${desc}</td>
  <td><a href="/company/01234567/filing-history/${id}/document?format=pdf&amp;download=0">View PDF</a> (5 pages)
  ${ixbrl ? `<a href="/company/01234567/filing-history/${id}/document?format=xhtml&amp;download=1">Download iXBRL</a>` : ""}
  </td>
</tr>`;

const historyHtml = `<table id="fhTable">
${row("AAAA", "AA", "Total exemption full accounts made up to 31 March 2021", true)}
${row("BBBB", "CS01", "Confirmation statement made on 1 June 2020 with no updates", false)}
${row("CCCC", "AA", "Total exemption full accounts made up to 31 March 2020", false)}
${row("DDDD", "AA", "Total exemption full accounts made up to 31 March 2019", false)}
</table>`;

describe("parseFilingHistory", () => {
  const items = parseFilingHistory(historyHtml);
  it("reads rows with period ends, pages and iXBRL availability", () => {
    expect(items.map((i) => i.transactionId)).toEqual(["AAAA", "BBBB", "CCCC", "DDDD"]);
    expect(items[0]).toMatchObject({
      type: "AA",
      periodEnd: "2021-03-31",
      pages: 5,
      hasPdf: true,
      hasIxbrl: true,
    });
    expect(items[2]!.hasIxbrl).toBe(false);
    expect(items[1]!.periodEnd).toBeNull();
  });
  it("parses dates", () => {
    expect(parseMadeUpTo("accounts made up to 5 February 2014")).toBe("2014-02-05");
    expect(parseMadeUpTo("nothing here")).toBeNull();
  });
  it("finds the original filing for a date", () => {
    expect(findAccountsFor(items, "2020-03-31")?.transactionId).toBe("CCCC");
    expect(findAccountsFor(items, "1999-01-01")).toBeUndefined();
  });
});

describe("findPair", () => {
  const items = parseFilingHistory(historyHtml);
  it("picks a PDF-only year followed by an iXBRL year", () => {
    const pair = findPair(items);
    expect(pair?.n.transactionId).toBe("CCCC");
    expect(pair?.next.transactionId).toBe("AAAA");
  });
  it("returns nothing when every year has iXBRL or none does", () => {
    const all: FilingItem[] = items.map((i) => ({ ...i, hasIxbrl: true }));
    const none: FilingItem[] = items.map((i) => ({ ...i, hasIxbrl: false }));
    expect(findPair(all)).toBeUndefined();
    expect(findPair(none)).toBeUndefined();
  });
});

describe("comparativeTruth", () => {
  const parsed = parseIxbrl(ixbrlHtml);
  it("derives the prior period end from the comparative contexts", () => {
    expect(priorPeriodEnd(parsed, "2026-03-31")).toBe("2025-03-31");
  });
  it("returns prior-year truth without names or directors", () => {
    const ct = comparativeTruth(parsed, "01234567", "2026-03-31");
    expect(ct).not.toBeNull();
    expect(ct!.priorPeriodEnd).toBe("2025-03-31");
    expect(ct!.truth.periodEnd).toBe("2025-03-31");
    expect(ct!.truth.directors).toBeUndefined();
    expect(ct!.truth.companyName).toBeUndefined();
    expect(ct!.excluded).toBeNull();
  });
  it("excludes documents that mention a restatement", () => {
    const restated = parseIxbrl(
      ixbrlHtml.replace("</body>", "<p>The prior year figures have been restated.</p></body>"),
    );
    expect(comparativeTruth(restated, "01234567", "2026-03-31")?.excluded).toBe(
      "restatement-language",
    );
  });
});

describe("balance-sheet page selection", () => {
  const bs =
    "BALANCE SHEET\nFixed assets\nCurrent assets\nDebtors\nCreditors\nNet current assets\nCapital and reserves";
  it("scores balance-sheet text above notes", () => {
    expect(balanceSheetScore(bs)).toBeGreaterThan(
      balanceSheetScore("Notes to the accounts\nAccounting policies"),
    );
  });
  it("picks the highest-scoring page, ties to the earlier one", () => {
    expect(selectBalanceSheetPage(["Cover page", bs, "Notes", bs]).index).toBe(1);
    expect(selectBalanceSheetPage(["a", "b"]).index).toBe(0);
  });
});

describe("summarisePages", () => {
  const base = {
    sentPages: 2,
    allScored: 5,
    allCorrect: 5,
    validatorsPassed: true,
    parseError: false,
    promptTokens: 1,
    wrong: [],
  };
  const results: PageResult[] = [
    {
      ...base,
      idHash: "a",
      primaryScored: 10,
      primaryCorrect: 10,
      seconds: 30,
      fields: { periodEnd: true, netAssets: true },
    },
    {
      ...base,
      idHash: "b",
      primaryScored: 10,
      primaryCorrect: 8,
      allCorrect: 3,
      validatorsPassed: false,
      seconds: 50,
      fields: { periodEnd: true, netAssets: false },
      wrong: [{ field: "netAssets", truth: 5, predicted: 6, category: "model-misread" }],
    },
  ];
  const cond = {
    model: "m",
    mode: "vision" as const,
    pages: "multi" as const,
    label: "m-vision-multi",
  };
  it("aggregates accuracy, validators and timing", () => {
    const s = summarisePages(cond, results);
    expect(s).toMatchObject({
      docs: 2,
      primaryScored: 20,
      primaryCorrect: 18,
      primaryAccuracy: 0.9,
      docsAllPrimaryCorrect: 1,
      docsAllCorrect: 1,
      validatorPass: 1,
      meanSecondsPerDoc: 40,
      meanPagesSent: 2,
    });
    expect(s.fieldAccuracy.netAssets).toEqual({ scored: 2, correct: 1 });
    expect(s.failureCategories).toEqual({ "model-misread": 1 });
  });
});

describe("multi-page selection", () => {
  const cover = "ACME LIMITED\nCompany Registration No. 01234567\nReport of the directors";
  const bs =
    "BALANCE SHEET\nFixed assets\nCurrent assets\nDebtors\nCreditors\nNet current assets\nCapital and reserves";
  const pl =
    "PROFIT AND LOSS ACCOUNT\nTurnover\nGross profit\nOperating profit\nProfit for the financial year";
  const notes = "Notes\nThe average number of employees during the year was 7\nStaff costs";
  const filler = "Accounting policies\nDepreciation";

  it("scores profit-and-loss and employee pages", () => {
    expect(profitAndLossScore(pl)).toBeGreaterThan(profitAndLossScore(filler));
    expect(employeesScore(notes)).toBeGreaterThanOrEqual(5);
    expect(COMPANY_NUMBER_LABEL.exec(cover)?.[1]).toBe("01234567");
  });
  it("sends short documents whole", () => {
    const sel = selectPages([cover, bs, notes]);
    expect(sel.pages).toEqual([1, 2, 3]);
    expect(sel.balanceSheet).toBe(2);
  });
  it("picks balance sheet, company-number page, profit and loss and employees pages in document order", () => {
    const sel = selectPages([cover, filler, pl, bs, filler, notes, filler]);
    expect(sel.pages).toEqual([1, 3, 4, 6]);
    expect(sel.roles).toEqual({
      1: "cover",
      3: "profitAndLoss",
      4: "balanceSheet",
      6: "employees",
    });
  });
  it("uses page 1 as the cover when no company number is printed, and never exceeds the cap", () => {
    const sel = selectPages(["Cover with no number", filler, filler, bs, pl, notes], 3);
    expect(sel.pages).toEqual([1, 4, 5]);
    expect(sel.pages.length).toBeLessThanOrEqual(3);
  });
  it("skips roles that no page supports", () => {
    expect(selectPages([filler, filler, filler, bs, filler]).pages).toEqual([1, 4]);
  });
});

describe("page text for the OCR route", () => {
  it("labels pages and trims to the budget", () => {
    const text = joinPageText([
      { page: 2, text: "a".repeat(20_000) },
      { page: 5, text: "short" },
    ]);
    expect(text).toContain("--- Page 2 ---");
    expect(text).toContain("--- Page 5 ---\nshort");
    expect(text.length).toBeLessThan(13_000);
  });
});

describe("failure classification", () => {
  const sent = "Net assets 201,546 Debtors 79,069";
  const all = `${sent}\nProfit for the year 96,437`;
  it("separates page-selection misses from model errors and truth problems", () => {
    expect(classifyFailure("profitLoss", 96_437, null, sent, all)).toBe("page-selection-miss");
    expect(classifyFailure("netAssets", 201_546, null, sent, all)).toBe("model-omitted");
    expect(classifyFailure("netAssets", 201_546, 79_069, sent, all)).toBe("model-misread");
    expect(classifyFailure("netAssets", 201_546, 123_456, sent, all)).toBe(
      "model-wrong-not-printed",
    );
    expect(classifyFailure("cashAtBank", 555_555, null, sent, all)).toBe("truth-not-in-document");
  });
  it("reads dates and company numbers as printed", () => {
    expect(valueInText("periodEnd", "2017-04-30", "Balance sheet as at 30 April 2017")).toBe(true);
    expect(valueInText("companyNumber", "01234567", "Company no. 1234567")).toBe(true);
    expect(valueInText("companyNumber", "07654321", "Company no. 1234567")).toBe(false);
  });
});

describe("documentUrl", () => {
  it("builds public web document URLs", () => {
    expect(documentUrl("01234567", "AAAA", "pdf")).toContain(
      "/company/01234567/filing-history/AAAA/document?format=pdf",
    );
  });
});
