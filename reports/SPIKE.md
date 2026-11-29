# Scanned accounts: Gemma reading image-only filings

Question: can Gemma 4 read scanned (image-only) UK accounts well enough to extract the same fields as the tagged-filing benchmark, and should the default route be Gemma reading page images (vision) or tesseract OCR text passed to Gemma?

All figures below come from `reports/spike-scanned.json` (scores per route and per document, sequential ids only). Gemma (`gemma4:31b` through Ollama, `think:false`, temperature 0, seed 42) is the only model. Tesseract is a non-model OCR step used to find pages and, on the OCR route, to produce the text Gemma reads.

## Method

- **Truth.** For each company, year N is filed as an image-only PDF and year N+1 as iXBRL. Year N's truth is the comparative column of year N+1's iXBRL. Documents that mention a restatement are excluded. Company name and directors are not scored.
- **Access.** Public Companies House web pages and document downloads only, no API key, serial requests at least 2.5 s apart. 455 company pages were queried, 99 had a PDF-only year followed by an iXBRL year, and 64 passed the filters (at least 5 truth fields, comparative date matches the scanned year, at most 14 pages, no restatement language). None of the 64 PDFs has a text layer.
- **Page choice (deterministic, from OCR text).** The balance-sheet page, the page that prints the company number (or page 1), the profit-and-loss page and the page that discusses employees, capped at 4 pages. Documents of 3 pages or fewer are sent whole. All chosen pages go in one request. The vision route sends the page images (150 dpi); the OCR route sends their tesseract text (300 dpi), page-labelled and trimmed to 12,000 characters.
- **Scoring.** Every truth field is scored: exact match for strings, within £1 or 0.5% for money. "Primary" is the period end plus the 13 money fields; "all-field" adds company number and average employees.

## Sample

64 scanned documents from 64 companies, mean 6.3 pages per document, mean 2.6 pages sent. 621 scored truth fields, 529 of them primary.

- **Year scanned:** 2013 x1, 2014 x4, 2015 x3, 2016 x6, 2017 x12, 2018 x6, 2019 x5, 2020 x4, 2021 x9, 2022 x1, 2023 x4, 2024 x5, 2025 x4.
- **Accounts type:** total exemption full 23, micro 18, total exemption small 12, dormant 5, unaudited abridged 3, small company 2, full accounts 1.
- Companies were drawn from those registered before about 2014, so recent incorporations are not represented. The set is pinned by hashed PDF ids in `spike-scanned.json`; the sequential ids map to companies only in a local, ignored file.

## Results

### Raw scores (all 621 truth fields, no adjustment)

| | Vision | OCR text to Gemma |
|---|---|---|
| Primary-field accuracy | 477/529 = 90.2% | 466/529 = 88.1% |
| All-field accuracy | 556/621 = 89.5% | 545/621 = 87.8% |
| Documents with every primary field correct | 43/64 | 41/64 |
| Documents with every field correct | 35/64 | 35/64 |
| Validators pass | 63/64 | 60/64 |
| Parse failures | 0 | 0 |
| Mean seconds per document | 62.2 | 58.2 |
| Median / slowest seconds | 47.9 / 108.8 | 44.7 / 105.1 |
| Mean pages sent | 2.6 | 2.6 |
| Total time | 3,979 s | 3,724 s |

### Adjusted scores and why they are needed

The comparative column of the following year's filing is not always what was originally printed. Two adjustments are shown, both applied identically to both routes:

- **Adjusted.** Leaves out a truth field when its value is not found in the document's OCR text and neither route reproduced it, so nothing in the evidence confirms the truth is printed on the scan. This leaves out 32 of 621 fields (27 of 529 primary) in 12 documents.
- **Strict.** Adjusted, plus leaves out fields where both routes returned the same non-null value that differs from the truth. This is either truth contamination or an error the model makes every time, so it is an upper bound and not the headline. It leaves out 10 more primary fields.

| | Vision | OCR text to Gemma |
|---|---|---|
| Adjusted primary | 477/502 = 95.0% | 466/502 = 92.8% |
| Adjusted all-field | 556/589 = 94.4% | 545/589 = 92.5% |
| Adjusted docs, all primary correct | 48/64 | 46/64 |
| Adjusted docs, all fields correct | 43/64 | 43/64 |
| Strict primary | 477/492 = 97.0% | 466/492 = 94.7% |
| Strict all-field | 556/579 = 96.0% | 545/579 = 94.1% |
| Strict docs, all primary / all fields correct | 52/64 / 45/64 | 49/64 / 45/64 |

The adjustments rely on OCR text and on the routes' own answers, so they lean optimistic. The page images were checked by eye for the two documents described below; the other adjustments were not.

### Per-field accuracy (raw)

| Field | Scored | Vision | OCR text |
|---|---|---|---|
| Period end | 64 | 64 | 63 |
| Company number | 60 | 58 | 58 |
| Fixed assets | 30 | 28 | 28 |
| Current assets | 58 | 48 | 50 |
| Debtors | 33 | 26 | 26 |
| Cash at bank | 43 | 39 | 37 |
| Creditors within one year | 48 | 43 | 41 |
| Net current assets | 58 | 52 | 51 |
| Total assets less current liabilities | 53 | 48 | 46 |
| Creditors after one year | 9 | 7 | 7 |
| Provisions | 20 | 16 | 16 |
| Net assets | 51 | 48 | 45 |
| Equity | 59 | 57 | 54 |
| Average employees | 32 | 21 | 21 |
| Profit or loss | 2 | 0 | 1 |
| Turnover | 1 | 1 | 1 |

Profit and turnover have almost no scored fields (the scanned filings are mostly abridged, with no profit and loss account), so this run says nothing reliable about reading them.

### Failure categories (wrong fields, raw)

| Category | Vision | OCR text |
|---|---|---|
| Truth value not found anywhere in the OCR text | 32 | 39 |
| Value was on a sent page, model returned nothing | 17 | 17 |
| Value was on a sent page, model returned a different number | 13 | 16 |
| Value is in the document but not on a page that was sent | 2 | 4 |
| Model returned a number not printed on the sent pages | 1 | 0 |
| **Total wrong** | **65** | **76** |

The first row is mostly a truth problem, not a reading problem. On vision, 31 primary fields that were absent from the OCR text were still read correctly, which shows tesseract misses values that the image shows.

### What the failures look like

- **Comparative differs from the scan (truth contamination).** In one filing the year columns are printed oldest first, and both routes took the current-year column correctly, but the truth held zero for every balance-sheet field. In another, the printed statement shows an "accruals and deferred income" line below net current assets, while the next year's tagged comparative folds it into creditors, so truth for current assets, creditors and net current assets is a few percent different from the printed figures. Both routes read the printed numbers. Several other documents show the same pattern of small differences that both routes agree on (30 fields in all where both routes gave the same non-null value that differs from truth).
- **Sign convention.** Two documents have provisions tagged as a negative number while the schema asks for a positive amount.
- **Nil lines.** Truth is 0 and the model returned nothing for a blank or dash line: 12 fields on vision (8 primary), 11 on OCR (7 primary). Accepting an empty answer for a nil line would add those to the scores. Average employees is the weakest field on both routes (21 of 32), partly for this reason and partly because the note is not always on a sent page.
- **Garbled OCR.** On one low-quality scan tesseract produced text with the wrong company number, a wrong date and wrong figures, and the OCR route repeated them. Vision read the page correctly. Across the 529 primary fields, vision was right and OCR wrong on 14, OCR right and vision wrong on 3, and both were wrong on 49 (463 both right).
- **Digit misreads.** Both routes sometimes misread a digit on skewed or low-contrast scans (for example a six-digit total read about 8% high on vision, or a three-digit figure read as four digits on OCR, or one wrong digit in an eight-digit company number on vision). The errors differ by route, so they are not shared.
- **Page selection.** In one document the company number was on a page that was not sent, on both routes. Overall 2 fields on vision and 4 on OCR were on pages that were not sent.
- **Validators.** Vision fails a hard check on 1 document (total assets less current liabilities, on a document where every scored field matched). OCR fails on 4: cash plus debtors on two, and net current assets, total assets less current liabilities and equity-equals-net-assets on one each. All four OCR failures coincide with at least one wrong field, so the checks caught real errors there.

## Multi-page against single page (the original 12 documents)

The earlier single-page spike (one balance-sheet page per document) used 12 documents, which are the first 12 here. Same truth, same 88 primary fields. Single-page validators used the old net-current-assets check; multi-page used the new one.

| Route | Primary | All-field | Docs all fields correct | Validators pass | s/doc |
|---|---|---|---|---|---|
| Vision single page, 120 dpi | 84/88 = 95.5% | 94/106 = 88.7% | 3/12 | 9/12 | 60.3 |
| Vision single page, 200 dpi | 85/88 = 96.6% | 95/106 = 89.6% | 3/12 | 9/12 | 58.4 |
| OCR text single page | 86/88 = 97.7% | 96/106 = 90.6% | 3/12 | 9/12 | 57.6 |
| Vision multi-page | 86/88 = 97.7% | 101/106 = 95.3% | 7/12 | 12/12 | 61.5 |
| OCR text multi-page | 85/88 = 96.6% | 101/106 = 95.3% | 7/12 | 12/12 | 58.0 |

Multi-page was **mixed on the primary fields and clearly helpful overall**. On the primary fields vision gained 1 to 2 fields of 88 and OCR lost 1, which is noise. The gain is in the fields a single balance-sheet page cannot show: all-field accuracy rose by 5 to 7 fields of 106 (from 88.7-90.6% to 95.3%), documents with every field correct went from 3 to 7 of 12, and validators passed on all 12. The three single-page validator failures were all the prepayments pattern (net current assets above current assets minus creditors), which the validator fix now accepts; a missing company number does not fail any check. Sending more pages did not slow things down: seconds per document stayed within about 3 seconds of the single-page runs.

## Validator fix

Net current assets above current assets minus creditors used to fail the hard check. Many accounts show a further current-asset line (prepayments and accrued income) below the current-assets subtotal. That gap now passes the hard check and raises a soft flag, which clears when the gap figure is printed in the document text. A shortfall still fails. Unit tests cover the prepayments case, the printed-figure case, the shortfall case and the exact-match case. This also changes the text benchmark's validators, so benchmark numbers on `main` predate it.

## Recommended default: vision

Vision is the better default, narrowly. It was ahead on the primary fields (90.2% against 88.1% raw, 95.0% against 92.8% adjusted), on validator passes (63 against 60) and on documents with every primary field correct (43 against 41). Field by field it won 14 and lost 3 (an exact sign test gives p of about 0.013, but fields within a document are not independent, so treat that as indicative). It also survives scans where tesseract fails outright, which is the case that matters for scans. It is about 4 seconds per document (7%) slower.

Keep the OCR text anyway. It is the only source for the "number is printed in the document" grounding check, and a disagreement between the two routes is a cheap flag for human review. That use is a suggestion and has not been tested here.

## Limits and risks

- **Truth contamination.** The method depends on the following year's comparative matching the scan. It did not for a noticeable minority of documents (12 of 64 have at least one field the evidence cannot confirm), so raw scores understate the models and adjusted scores overstate them. The true figure lies between them.
- **Small sample.** 64 documents, one run each, one model. One field is about 0.2 percentage points on all-field accuracy.
- **Selection.** Only companies registered before about 2014, found through web filing histories. Recent scanned filings and other filing types are not represented.
- **Unreviewed by eye.** Page images were checked for a handful of documents, not all 64.
- **Models.** Only `gemma4:31b` was run. `26b` and `12b` are not installed and were not pulled because the Mac's disk is tight (about 25 GB free).
- **Not tested.** Profit and turnover reading, group accounts, a larger context window, an image-resolution setting (Ollama resizes images to a fixed budget; token counts were identical at 120 and 200 dpi in the earlier spike), and the review flag suggested above.
- **Identifiers.** Committed ids are sequential. The mapping to companies is kept only in a local, ignored file.

## Reproduce

```bash
npm ci && npm run build
node dist/cli.js spike-find --want 64 --max-queries 800    # discovery, polite rate, no API key
node dist/cli.js spike-prepare                              # download PDFs, OCR, choose pages
node dist/cli.js spike-run --model gemma4:31b --mode ocr --pages multi
node dist/cli.js spike-run --model gemma4:31b --mode vision --pages multi
node scripts/spike-report.mjs                               # writes reports/spike-scanned.json
```

`scripts/run-spike.sh` chains these. Downloaded PDFs, images and raw outputs live under the ignored `data/spike/`.
