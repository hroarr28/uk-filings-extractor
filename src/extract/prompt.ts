import type { ChatMessage } from "../gemma/client.js";
import type { PromptConfig } from "../schema.js";
import type { CheckResult } from "../validate/validators.js";

export const FIELD_GUIDE = `Fields (current financial year only, never the comparative prior-year column):
- companyNumber: the Companies House registered number, e.g. "01234567" or "SC123456".
- companyName: the registered company name.
- periodStart / periodEnd: the accounting period as YYYY-MM-DD. periodEnd is the balance sheet date.
- amountsIn: "pounds" if figures are in £, "thousands" if the accounts state £000 or £'000.
- averageEmployees: average number of employees (including directors) during the year.
- turnover: turnover / revenue for the year.
- profitLoss: profit or loss for the financial year (negative for a loss).
- fixedAssets: total fixed assets.
- currentAssets: total current assets.
- debtors: total debtors.
- cashAtBank: cash at bank and in hand.
- creditorsWithinOneYear: creditors: amounts falling due within one year (positive number).
- netCurrentAssets: net current assets (negative if net current liabilities).
- totalAssetsLessCurrentLiabilities: total assets less current liabilities.
- creditorsAfterOneYear: creditors: amounts falling due after more than one year (positive number).
- provisions: provisions for liabilities (positive number).
- netAssets: net assets (negative if net liabilities).
- equity: total capital and reserves / shareholders' funds.
- directors: names of the directors listed in the document.
Use null for any figure that is not shown. Copy numbers exactly as printed (without commas), using the figure printed for the current year.`;

export function systemPrompt(config: PromptConfig): string {
  const guidance = config.guidance.length
    ? `\n\nAdditional rules:\n${config.guidance.map((g, i) => `${i + 1}. ${g}`).join("\n")}`
    : "";
  return `You extract structured data from UK company annual accounts filed at Companies House. Reply with a single JSON object only.\n\n${FIELD_GUIDE}${guidance}`;
}

export function buildMessages(
  config: PromptConfig,
  documentText: string,
  images?: string[],
): ChatMessage[] {
  if (images && images.length > 0) {
    return [
      { role: "system", content: systemPrompt(config) },
      {
        role: "user",
        content:
          images.length === 1
            ? "The attached image is one scanned page from a set of UK company accounts (usually the balance sheet). Read the figures in the current-year column and return the JSON object."
            : `The ${images.length} attached images are scanned pages, in order, from one set of UK company accounts. Together they usually show the company number and name, the balance sheet, the profit and loss account and the note on employees. Take each field from the page that shows it, read the current-year column, and return one JSON object.`,
        images,
      },
    ];
  }
  return [
    { role: "system", content: systemPrompt(config) },
    {
      role: "user",
      content: `Accounts document text:\n<<<\n${documentText}\n>>>\n\nReturn the JSON object.`,
    },
  ];
}

export function repairMessage(failures: CheckResult[]): ChatMessage {
  return {
    role: "user",
    content: `Your answer fails these accounting checks:\n${failures
      .map((f) => `- ${f.message}`)
      .join(
        "\n",
      )}\n\nRe-read the balance sheet for the current year and return the corrected JSON object. Only change figures that are wrong; keep null for figures that are not shown.`,
  };
}
