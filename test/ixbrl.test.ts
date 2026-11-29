import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { localName, parseIxNumber, parseIxbrl } from "../src/ixbrl/parse.js";
import { deriveTruth, parseFilingName } from "../src/ixbrl/truth.js";

const FIXTURE = "Prod223_0000_01234567_20260331.html";
const html = fs.readFileSync(path.join(import.meta.dirname, "fixtures", FIXTURE), "utf8");

describe("parseIxNumber", () => {
  it("reads UK formats", () => {
    expect(parseIxNumber("12,500", "ixt2:numdotdecimal")).toBe(12500);
    expect(parseIxNumber("1.234,50", "ixt:numcommadecimal")).toBe(1234.5);
    expect(parseIxNumber("-", "ixt2:zerodash")).toBe(0);
    expect(parseIxNumber("", "ixt2:nocontent")).toBe(0);
    expect(parseIxNumber("abc", undefined)).toBeNull();
  });
  it("strips prefixes", () => {
    expect(localName("uk-core:NetAssetsLiabilities")).toBe("NetAssetsLiabilities");
  });
});

describe("parseIxbrl", () => {
  const parsed = parseIxbrl(html);

  it("collects contexts with dimensions", () => {
    expect(parsed.contexts.get("I1")?.instant).toBe("2026-03-31");
    expect(parsed.contexts.get("D1")?.startDate).toBe("2025-04-01");
    expect(parsed.contexts.get("I1_W")?.dims).toEqual({
      MaturitiesOrExpirationPeriodsDimension: "WithinOneYear",
    });
  });

  it("applies sign and scale", () => {
    const loss = parsed.facts.find((f) => f.name === "ProfitLoss");
    expect(loss).toMatchObject({ kind: "numeric", value: -1200 });
  });

  it("marks header facts hidden and keeps them out of the text", () => {
    const hidden = parsed.facts.find((f) => f.name === "TurnoverRevenue");
    expect(hidden?.hidden).toBe(true);
    expect(parsed.text).not.toContain("999,999");
    expect(parsed.text).not.toContain("color:red");
  });

  it("renders table rows on one line", () => {
    expect(parsed.text).toContain("Fixed assets | 12,500 | 10,000");
    expect(parsed.text).toContain("Example Widgets Limited");
  });
});

describe("deriveTruth", () => {
  it("parses bulk filenames", () => {
    expect(parseFilingName(FIXTURE)).toEqual({
      companyNumber: "01234567",
      periodEnd: "2026-03-31",
    });
    expect(parseFilingName("Prod223_4320_SC302400_20260331.html")?.companyNumber).toBe("SC302400");
    expect(parseFilingName("readme.txt")).toBeNull();
  });

  it("selects current-period, undimensioned facts and maps creditor dimensions", () => {
    const { truth, conflicts } = deriveTruth(parseIxbrl(html), parseFilingName(FIXTURE)!);
    expect(conflicts).toEqual([]);
    expect(truth).toMatchObject({
      companyNumber: "01234567",
      companyName: "Example Widgets Limited",
      periodEnd: "2026-03-31",
      fixedAssets: 12500,
      currentAssets: 40000,
      cashAtBank: 15250,
      creditorsWithinOneYear: 18000,
      creditorsAfterOneYear: 4500,
      provisions: 0,
      netCurrentAssets: 22000,
      totalAssetsLessCurrentLiabilities: 34500,
      netAssets: 30000,
      equity: 30000,
      profitLoss: -1200,
      averageEmployees: 3,
    });
    // hidden-only facts are never ground truth
    expect(truth.turnover).toBeUndefined();
    // titles are ignored when de-duplicating director names
    expect(truth.directors).toEqual(["Mrs Jane Example"]);
  });
});
