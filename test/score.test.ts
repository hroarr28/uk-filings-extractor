import { describe, expect, it } from "vitest";
import {
  directorRecall,
  normaliseCompanyName,
  scoreDocument,
  withinTolerance,
} from "../src/eval/score.js";
import { extraction } from "./helpers.js";

describe("scoring", () => {
  it("normalises company names", () => {
    expect(normaliseCompanyName("Example & Sons Ltd.")).toBe(
      normaliseCompanyName("EXAMPLE AND SONS LIMITED"),
    );
  });
  it("uses a small numeric tolerance", () => {
    expect(withinTolerance(1001, 1000)).toBe(true);
    expect(withinTolerance(100_400, 100_000)).toBe(true);
    expect(withinTolerance(101_000, 100_000)).toBe(false);
  });
  it("matches director names by surname and initial", () => {
    expect(directorRecall(["J Example"], ["Mrs Jane Example"])).toBe(1);
    expect(directorRecall(["A Other"], ["Jane Example", "A Other"])).toBe(0.5);
  });
  it("scores only fields with ground truth and counts spurious ones", () => {
    const s = scoreDocument(
      extraction({
        companyNumber: "01234567",
        netAssets: 30000,
        equity: 29000,
        turnover: 5000,
        directors: ["Jane Example"],
      }),
      {
        companyNumber: "01234567",
        netAssets: 30000,
        equity: 30000,
        cashAtBank: 10,
        directors: ["Jane Example"],
      },
    );
    expect(s.scored).toBe(5);
    expect(s.correct).toBe(3);
    expect(s.fields.find((f) => f.field === "cashAtBank")?.missing).toBe(true);
    expect(s.spurious).toEqual(["turnover"]);
  });
});
