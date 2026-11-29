# Results

Generated 2026-11-28T21:53:11.654Z with `gemma4:31b` running locally through Ollama.

Sample: 100 filings from the Companies House Accounts Data Product for 2026-10-02 (seed `ukfx-2026`), split 30 train / 30 dev / 40 test. Ground truth is the iXBRL tags in each filing; the model only sees the untagged text.

## Held-out test split

| Run | Docs | Fields scored | Field accuracy (tolerant) | Exact field match | All fields correct (doc) | Validator pass rate | Repairs used | Mean s/doc |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (v0) | 40 | 453 | 98.5% | 98.5% | 92.5% | 87.5% | 0.0% | 46.2 |
| Tuned (v2) | 40 | 453 | 98.7% | 98.7% | 92.5% | 92.5% | 5.0% | 54.4 |

## Per field (test split)

| Field | Scored (test) | Baseline | Tuned |
|---|---:|---:|---:|
| companyNumber | 40 | 100.0% | 100.0% |
| companyName | 40 | 100.0% | 100.0% |
| periodEnd | 40 | 100.0% | 100.0% |
| averageEmployees | 29 | 100.0% | 100.0% |
| fixedAssets | 22 | 100.0% | 100.0% |
| currentAssets | 38 | 100.0% | 94.7% |
| debtors | 9 | 100.0% | 100.0% |
| cashAtBank | 15 | 100.0% | 100.0% |
| creditorsWithinOneYear | 33 | 100.0% | 100.0% |
| netCurrentAssets | 39 | 97.4% | 97.4% |
| totalAssetsLessCurrentLiabilities | 37 | 97.3% | 97.3% |
| creditorsAfterOneYear | 8 | 87.5% | 100.0% |
| provisions | 6 | 100.0% | 100.0% |
| netAssets | 37 | 94.6% | 97.3% |
| equity | 33 | 93.9% | 97.0% |
| directors | 27 | 100.0% | 100.0% |

## Tuning loop

Candidates are proposed by the model from its own training-split mistakes, must not regress on train, and are accepted only if they beat the best dev score.

| Iteration | Candidate | Train | Dev | Decision | Reason |
|---:|---|---:|---:|---|---|
| 1 | v1 | 97.4% | 93.2% | rejected | dev did not improve enough (0.9294 -> 0.9324, need +0.005) |
| 2 | v2 | 97.4% | 93.5% | accepted | dev improved 0.9294 -> 0.9353 |
| 3 | v3 | 97.4% | 93.2% | rejected | dev did not improve enough (0.9353 -> 0.9324, need +0.005) |
| 4 | v4 | 97.4% | 92.9% | rejected | dev did not improve enough (0.9353 -> 0.9294, need +0.005) |

Baseline dev: 92.9%; best dev: 93.5%.

### Accepted rules (v2)

1. If a field is explicitly marked with a dash '-', 'nil', or '0', return 0 instead of null.
2. Treat figures in brackets '()' as negative numbers, unless the field definition explicitly requires a positive number.
3. For 'creditorsWithinOneYear', 'creditorsAfterOneYear', and 'provisions', always return the value as a positive number, regardless of brackets.
4. Ensure 'netCurrentAssets', 'netAssets', and 'equity' are negative if the document indicates a liability or deficit.
5. Verify that the extracted value is from the current financial year column and not the comparative prior-year column.
6. When extracting directors, capture all names listed in the directors' or officers' section of the document.

Options: `{"repairOnValidationFailure":true,"dropUngroundedNumbers":false}`

## Durations

- baseline + tuning (train/dev): 271.6 min
- baseline test: 30.8 min
- tuned test: 36.3 min
- total wall clock: 338.8 min
