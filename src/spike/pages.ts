/** Weighted phrases that identify a balance-sheet page in OCR text. */
const PHRASES: [RegExp, number][] = [
  [/balance\s+sheet/i, 3],
  [/total\s+assets\s+less\s+current\s+liabilities/i, 3],
  [/net\s+current\s+(?:assets|liabilities)/i, 2],
  [/fixed\s+assets/i, 2],
  [/current\s+assets/i, 2],
  [/creditors/i, 2],
  [/net\s+(?:assets|liabilities)/i, 2],
  [/capital\s+and\s+reserves/i, 2],
  [/called\s+up\s+(?:share\s+)?capital/i, 1],
  [/shareholders.{0,3}\s+funds/i, 1],
  [/debtors/i, 1],
  [/cash\s+at\s+bank/i, 1],
  [/tangible\s+assets/i, 1],
  [/profit\s+and\s+loss\s+account/i, 1],
];

export function balanceSheetScore(text: string): number {
  return PHRASES.reduce((sum, [re, w]) => sum + (re.test(text) ? w : 0), 0);
}

export interface PageChoice {
  /** Zero-based index of the chosen page. */
  index: number;
  scores: number[];
}

/** Pick the page with the most balance-sheet phrases; ties go to the earlier page. */
export function selectBalanceSheetPage(pageTexts: string[]): PageChoice {
  const scores = pageTexts.map(balanceSheetScore);
  let index = 0;
  scores.forEach((s, i) => {
    if (s > (scores[index] ?? -1)) index = i;
  });
  return { index, scores };
}

const PL_PHRASES: [RegExp, number][] = [
  [/profit\s+and\s+loss\s+account/i, 3],
  [/turnover/i, 3],
  [/gross\s+(?:profit|loss)/i, 2],
  [/operating\s+(?:profit|loss)/i, 2],
  [
    /(?:profit|loss)\s+(?:or\s+loss\s+)?(?:for\s+the\s+(?:financial\s+)?(?:year|period)|before\s+tax)/i,
    3,
  ],
  [/administrative\s+expenses/i, 2],
  [/cost\s+of\s+sales/i, 1],
  [/tax(?:ation)?\s+on\s+(?:profit|loss|ordinary)/i, 1],
  [/retained\s+(?:profit|loss)/i, 1],
];

const EMPLOYEE_PHRASES: [RegExp, number][] = [
  [/average\s+(?:monthly\s+)?number\s+of\s+(?:persons|employees|staff|people)/i, 5],
  [/number\s+of\s+(?:persons\s+)?employ/i, 4],
  [/staff\s+costs/i, 2],
  [/wages\s+and\s+salaries/i, 1],
  [/employees/i, 1],
];

const weigh = (phrases: [RegExp, number][], text: string) =>
  phrases.reduce((sum, [re, w]) => sum + (re.test(text) ? w : 0), 0);

export const profitAndLossScore = (text: string) => weigh(PL_PHRASES, text);
export const employeesScore = (text: string) => weigh(EMPLOYEE_PHRASES, text);

/** A registered company number printed after a label such as "Company number" or "Registered in England No.". */
export const COMPANY_NUMBER_LABEL =
  /(?:company|registered|registration)\s*(?:registration\s*)?(?:no\.?|number)[^0-9A-Z]{0,14}((?:\d{8})|(?:[A-Z]{2}\d{6}))/i;

export type PageRole = "balanceSheet" | "cover" | "profitAndLoss" | "employees" | "all";

export interface PageSelection {
  /** 1-based page numbers to send, in document order. */
  pages: number[];
  /** Why each page was chosen. */
  roles: Record<number, PageRole>;
  /** 1-based balance-sheet page. */
  balanceSheet: number;
}

export const MAX_SENT_PAGES = 4;

/**
 * Deterministic page choice from OCR text: the balance sheet, the page that prints the company number
 * (or page 1), the profit and loss page and the page that discusses employees. Short documents are sent whole.
 */
export function selectPages(pageTexts: string[], maxPages = MAX_SENT_PAGES): PageSelection {
  const bsIndex = selectBalanceSheetPage(pageTexts).index;
  const roles: Record<number, PageRole> = {};
  if (pageTexts.length <= 3) {
    pageTexts.forEach((_, i) => (roles[i + 1] = "all"));
    return { pages: pageTexts.map((_, i) => i + 1), roles, balanceSheet: bsIndex + 1 };
  }
  const chosen: number[] = [];
  const add = (index: number, role: PageRole) => {
    if (index < 0 || chosen.includes(index) || chosen.length >= maxPages) return;
    chosen.push(index);
    roles[index + 1] = role;
  };
  add(bsIndex, "balanceSheet");

  const withNumber = pageTexts.findIndex((t) => COMPANY_NUMBER_LABEL.test(t));
  if (!chosen.includes(0) && (withNumber < 0 || !chosen.includes(withNumber))) {
    add(withNumber >= 0 ? withNumber : 0, "cover");
  }

  const best = (score: (t: string) => number, min: number) => {
    let idx = -1;
    let top = min - 1;
    pageTexts.forEach((t, i) => {
      if (chosen.includes(i)) return;
      const s = score(t);
      if (s > top) {
        top = s;
        idx = i;
      }
    });
    return idx;
  };
  add(best(profitAndLossScore, 5), "profitAndLoss");
  add(best(employeesScore, 4), "employees");

  const pages = chosen.map((i) => i + 1).sort((a, b) => a - b);
  return { pages, roles, balanceSheet: bsIndex + 1 };
}
