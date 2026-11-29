import { isGrounded, numbersInText } from "../validate/validators.js";

export type FailureCategory =
  | "page-selection-miss"
  | "truth-not-in-document"
  | "model-omitted"
  | "model-misread"
  | "model-wrong-not-printed";

export const CATEGORY_LABELS: Record<FailureCategory, string> = {
  "page-selection-miss": "Value is in the document but not on a page that was sent",
  "truth-not-in-document":
    "Truth value is not found anywhere in the OCR text (truth error or OCR miss)",
  "model-omitted": "Value was on a sent page but the model returned nothing",
  "model-misread": "Value was on a sent page but the model returned a different number",
  "model-wrong-not-printed": "Model returned a number that is not printed on the sent pages",
};

const compact = (s: string) => s.replace(/\s+/g, "");

/** True when the value appears in the text (numbers via thousands separators, strings and dates as printed). */
export function valueInText(field: string, value: unknown, text: string): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "number") {
    if (field === "averageEmployees") return numbersInText(text).has(Math.round(value));
    return isGrounded(value, numbersInText(text));
  }
  if (typeof value === "string") {
    if (field === "periodEnd" || field === "periodStart") {
      const [y, m, d] = value.split("-");
      return new RegExp(`${Number(d)}\\D{0,12}${y}|${d}[./-]${m}[./-](?:${y}|${y!.slice(2)})`).test(
        text,
      );
    }
    const flat = compact(text);
    return flat.includes(compact(value)) || flat.includes(compact(value).replace(/^0+/, ""));
  }
  return false;
}

/**
 * Deterministic reason for a wrong field. sentText is the OCR text of the pages the model saw;
 * allText is the OCR text of the whole document.
 */
export function classifyFailure(
  field: string,
  truth: unknown,
  predicted: unknown,
  sentText: string,
  allText: string,
): FailureCategory {
  const onSent = valueInText(field, truth, sentText);
  if (!onSent) {
    return valueInText(field, truth, allText) ? "page-selection-miss" : "truth-not-in-document";
  }
  if (predicted === null || predicted === undefined) return "model-omitted";
  return valueInText(field, predicted, sentText) ? "model-misread" : "model-wrong-not-printed";
}
