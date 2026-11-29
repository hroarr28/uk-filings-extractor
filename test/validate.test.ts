import { describe, expect, it } from "vitest";
import { normaliseCompanyNumber, normaliseDate, normaliseRaw } from "../src/extract/normalise.js";
import { isGrounded, numbersInText, validateExtraction } from "../src/validate/validators.js";
import { GOOD, extraction, raw } from "./helpers.js";

describe("normalise", () => {
  it("reads UK dates", () => {
    expect(normaliseDate("31 March 2026")).toBe("2026-03-31");
    expect(normaliseDate("5th Sept 2025")).toBe("2025-09-05");
    expect(normaliseDate("31.5.26")).toBe("2026-05-31");
    expect(normaliseDate("2026-03-31")).toBe("2026-03-31");
    expect(normaliseDate(null)).toBeNull();
  });
  it("pads company numbers", () => {
    expect(normaliseCompanyNumber("1234567")).toBe("01234567");
    expect(normaliseCompanyNumber("sc 123456")).toBe("SC123456");
  });
  it("applies thousands and liability sign conventions", () => {
    const e = normaliseRaw(
      raw({
        amountsIn: "thousands",
        currentAssets: 40,
        creditorsWithinOneYear: -18,
        netAssets: -3,
      }),
    );
    expect(e.currentAssets).toBe(40000);
    expect(e.creditorsWithinOneYear).toBe(18000);
    expect(e.netAssets).toBe(-3000);
  });
});

describe("validateExtraction", () => {
  it("passes a consistent balance sheet", () => {
    const v = validateExtraction(normaliseRaw(GOOD));
    expect(v.passed).toBe(true);
    expect(v.checks.length).toBeGreaterThan(5);
  });

  it("flags broken identities", () => {
    const v = validateExtraction(
      extraction({
        currentAssets: 100,
        creditorsWithinOneYear: 40,
        netCurrentAssets: 50,
        netAssets: 10,
        equity: 20,
      }),
    );
    const failed = v.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failed).toContain("net-current-assets");
    expect(failed).toContain("equity-equals-net-assets");
    expect(v.passed).toBe(false);
  });

  describe("net current assets with prepayments and accrued income", () => {
    // Current assets 261,047 less creditors 67,384 is 193,663; prepayments of 2,118 are shown below the
    // subtotal, so the printed net current assets are 195,781.
    const withPrepayments = extraction({
      currentAssets: 261_047,
      creditorsWithinOneYear: 67_384,
      netCurrentAssets: 195_781,
      totalAssetsLessCurrentLiabilities: 210_824,
      fixedAssets: 15_043,
      netAssets: 201_546,
      equity: 201_546,
    });

    it("does not fail the hard check when net current assets exceed the simple difference", () => {
      const v = validateExtraction(withPrepayments);
      expect(v.checks.find((c) => c.id === "net-current-assets")?.passed).toBe(true);
      expect(v.passed).toBe(true);
      expect(v.checks.find((c) => c.id === "net-current-assets-extra-lines")?.level).toBe("soft");
    });

    it("clears the soft flag when the extra line is printed in the document", () => {
      const v = validateExtraction(withPrepayments, "Prepayments and accrued income 2,118");
      expect(v.checks.find((c) => c.id === "net-current-assets-extra-lines")?.passed).toBe(true);
    });

    it("still fails when net current assets are below the simple difference", () => {
      const v = validateExtraction({ ...withPrepayments, netCurrentAssets: 190_000 });
      expect(v.checks.find((c) => c.id === "net-current-assets")?.passed).toBe(false);
      expect(v.passed).toBe(false);
    });

    it("adds no extra check when the identity holds exactly", () => {
      const v = validateExtraction({
        ...withPrepayments,
        netCurrentAssets: 193_663,
        totalAssetsLessCurrentLiabilities: 208_706,
        netAssets: 201_546,
      });
      expect(v.checks.some((c) => c.id === "net-current-assets-extra-lines")).toBe(false);
    });
  });

  it("checks formats, dates and component limits", () => {
    const v = validateExtraction(
      extraction({
        companyNumber: "12AB",
        periodEnd: "2026-02-30",
        currentAssets: 10,
        cashAtBank: 50,
        debtors: -1,
      }),
    );
    const failed = v.checks.filter((c) => !c.passed).map((c) => c.id);
    expect(failed).toEqual(
      expect.arrayContaining([
        "company-number-format",
        "period-end-date",
        "cashAtBank-within-current-assets",
        "debtors-sign",
      ]),
    );
  });

  it("reports ungrounded numbers as a soft failure", () => {
    const v = validateExtraction(
      extraction({ netAssets: 30000, equity: 30000, fixedAssets: 777 }),
      "Net assets 30,000",
    );
    expect(v.ungrounded).toEqual(["fixedAssets"]);
    expect(v.passed).toBe(true);
    expect(v.softFailures).toBe(1);
  });

  it("grounds values shown in thousands", () => {
    const nums = numbersInText("Net assets £000 1,234");
    expect(isGrounded(1234000, nums)).toBe(true);
    expect(isGrounded(0, nums)).toBe(true);
    expect(isGrounded(5, nums)).toBe(false);
  });
});
