# uk-filings-extractor

[![ci](https://github.com/hroarr28/uk-filings-extractor/actions/workflows/ci.yml/badge.svg)](https://github.com/hroarr28/uk-filings-extractor/actions/workflows/ci.yml)

**Turn UK company accounts into validated, typed data with a local Gemma 4 model, and prove how well it works.** A TypeScript CLI sends one filing, whether tagged HTML, a rendered scan or OCR text, to `gemma4:31b` through Ollama. It checks the answer with deterministic accounting rules, and scores every run against ground truth taken from Companies House's own tagged filings. Nothing leaves the machine, and each number in this README links to a report that reproduces it.

Gemma 4 is the only model in the project. Tesseract is used only as a non-model OCR step.

## Why it matters

Companies House has accepted accounts as inline XBRL (iXBRL), HTML with machine-readable tags, for years, but not every filing has been tagged: web filing and paper filing are still allowed, and older accounts on the register are image-only PDFs. From 1 April 2028, [every UK company must file accounts as iXBRL using commercial software](https://www.gov.uk/guidance/using-software-to-file-your-companys-information), and the web and paper services for accounts close. Tagged filings will then be the norm for new accounts. The existing back catalogue of scanned and paper accounts, and the unstructured accounts that companies, lenders and accountants exchange, will not go away.

Reading figures such as net assets or creditors due within one year out of those documents is a tedious back-office job with traps: current against prior-year columns, brackets for negatives, figures in £000, and subtotals that do not add up because a prepayments line sits below them. This project is a worked, measured answer to that problem, with a local model, an honest benchmark and a validator that tells you when not to trust a result.

## What it extracts

| Group | Fields |
|---|---|
| Identity | company number, company name, period end, directors |
| Balance sheet | fixed assets, current assets, debtors, cash at bank, creditors due within one year, net current assets, total assets less current liabilities, creditors due after one year, provisions, net assets, total equity |
| Profit and loss / notes | turnover, profit or loss, average employees |

The output is a typed object validated with zod (`src/schema.ts`). The same schema is sent to Ollama as a JSON-schema constraint, so the model cannot return a malformed shape.

## Architecture

Two routes share the same schema, normaliser, validators and scorer.

**Tagged filings (benchmark).** The tags are stripped, Gemma sees only the plain text a person would see, and the answer is scored against the tags.

```mermaid
flowchart LR
  bulk[Companies House<br/>Accounts Data Product<br/>daily iXBRL zip]
  sample[Seeded sample<br/>train / dev / test]
  parse[iXBRL parser]
  text[Plain text<br/>tags stripped]
  truth[Ground truth<br/>from visible tags]
  gemma[Gemma 4 31B<br/>Ollama /api/chat<br/>JSON-schema output]
  norm[Deterministic normaliser<br/>units, signs, dates, ids]
  val[Accounting validators]
  repair[Repair turn<br/>failed checks fed back]
  score[Scorer<br/>field accuracy, exact match,<br/>tolerance, pass rate]
  tune[Tuning loop<br/>Gemma proposes rules<br/>from train mistakes]
  gate{Better on<br/>dev split?}
  reports[reports/*.json<br/>RESULTS.md, index.html]

  bulk --> sample --> parse
  parse --> text --> gemma --> norm --> val
  val -- hard check failed --> repair --> gemma
  val --> score
  parse --> truth --> score
  score --> tune --> gate
  gate -- yes --> gemma
  gate -- no: discard --> tune
  score --> reports
```

**Scanned filings (experiment).** Truth comes from the comparative column of the next year's tagged filing. Pages are chosen deterministically from OCR text and sent in one request, either as images (vision) or as OCR text.

```mermaid
flowchart LR
  web[Companies House web pages<br/>PDF-only year N<br/>iXBRL year N+1]
  pdf[Scanned PDF]
  ocr[Tesseract OCR<br/>page finder]
  pages[Page choice<br/>balance sheet, company number,<br/>profit and loss, employees<br/>max 4 pages]
  vision[Page images]
  otext[OCR text]
  gemma[Gemma 4 31B<br/>one request per document]
  norm[Normaliser and validators]
  truth[Truth: year N+1 comparatives<br/>restatements excluded]
  score[Scorer<br/>raw and adjusted]

  web --> pdf --> ocr --> pages
  pages --> vision --> gemma
  pages --> otext --> gemma
  gemma --> norm --> score
  web --> truth --> score
```

## Quickstart

Requirements: Node 20+, [Ollama](https://ollama.com), and about 26 GB of unified or GPU memory for `gemma4:31b` at an 8k context. The scanned-accounts experiment also needs `tesseract` and `poppler` (`brew install tesseract poppler`, or the apt equivalents).

```bash
git clone https://github.com/hroarr28/uk-filings-extractor.git
cd uk-filings-extractor
ollama pull gemma4:31b          # about 20 GB
npm ci
npm run build

# Extract the bundled fictional filing (about 40 seconds on a Mac mini M4 Pro)
node dist/cli.js extract test/fixtures/Prod223_0000_01234567_20260331.html
```

The command prints the extraction, every validator check and the time taken. Abridged output for the fictional "Example Widgets Limited":

```json
{
  "extraction": {
    "companyNumber": "01234567",
    "periodEnd": "2026-03-31",
    "fixedAssets": 12500,
    "currentAssets": 40000,
    "creditorsWithinOneYear": 18000,
    "netCurrentAssets": 22000,
    "netAssets": 30000,
    "equity": 30000
  },
  "validation": { "passed": true }
}
```

`npm test` runs the unit tests with no network and no model (the Ollama client is mocked, and `test/setup.ts` makes any network call fail). `npm run check` runs typecheck, format check, tests and build.

## CLI usage

```bash
# Extract one filing (an iXBRL .html, or plain text), with an optional prompt configuration
node dist/cli.js extract path/to/filing.html --config prompts/tuned.json

# Download one Companies House daily bulk file and pick the seeded sample of 100 filings
node dist/cli.js fetch-sample
# Restore the exact pinned sample from a monthly archive you downloaded, checking every checksum
node dist/cli.js fetch-sample --pinned --zip Accounts_Bulk_Data-2026-10-02.zip

# Score a configuration on a split (train, dev, test or all)
node dist/cli.js eval --split test --config prompts/tuned.json

# Run the baseline, the self-improving prompt loop and the held-out test, in the background
./scripts/run-benchmark.sh --iterations 4

# Scanned-accounts experiment: find PDF-only filings, prepare pages, run both routes, write the report
node dist/cli.js spike-find --want 64 --max-queries 800
node dist/cli.js spike-prepare
node dist/cli.js spike-run --model gemma4:31b --mode vision --pages multi
node dist/cli.js spike-run --model gemma4:31b --mode ocr --pages multi
node scripts/spike-report.mjs
```

Configuration is through environment variables: `OLLAMA_URL` (default `http://127.0.0.1:11434`), `UKFX_MODEL` (default `gemma4:31b`; only Gemma models are accepted), `UKFX_NUM_CTX` (default 8192) and `UKFX_TIMEOUT_MS`. The discovery step makes polite, serial requests to public Companies House pages (at least 2.5 seconds apart) and needs no API key.

## Design

### Deterministic code around the model

The model reads text and copies numbers. Everything that can be done reliably without a model is done in code:

- **iXBRL parsing** (`src/ixbrl/parse.ts`). A single pass with htmlparser2 collects contexts, dimensions and facts, applies `scale` and `sign`, reads the iXBRL number formats (`numdotdecimal`, `numcommadecimal`, `zerodash` and others), and renders the visible page as text with table rows on one line. The hidden iXBRL header never reaches the model.
- **Ground truth** (`src/ixbrl/truth.ts`). Each field maps to taxonomy concepts and a period type. Creditors are split by the maturity or current/non-current dimension. Only undimensioned facts for the balance sheet date count. Facts that appear only in the hidden header are never used as truth, so the model is not marked down for numbers it could not see.
- **Normalisation** (`src/extract/normalise.ts`). The model reports `amountsIn: "pounds" | "thousands"` and copies figures as printed. Code applies the multiplier, makes liabilities positive, turns "31 March 2026" or "31.3.26" into ISO dates, and pads company numbers.
- **Validators** (`src/validate/validators.ts`). Hard checks: net current assets = current assets − creditors due within one year; total assets less current liabilities = fixed assets + net current assets; equity = net assets; cash and debtors fit inside current assets; liabilities are not negative; dates and company numbers are well formed; the period is no longer than 18 months. Net current assets may exceed that difference when a further current-asset line such as prepayments sits below the subtotal; that passes the hard check and raises a soft flag. Soft checks: net assets = total assets less current liabilities − long-term creditors − provisions (accruals can break this legitimately), and every figure must appear somewhere in the source text (a hallucination check).

### Validator-driven repair

When a hard check fails, the extractor can send Gemma the failed checks in plain English ("total equity 3,000 must equal net assets 30,000") and ask for a corrected answer once. Code keeps whichever answer fails fewer hard checks. This is a tunable option and is switched off in the baseline.

### Self-improving loop with a held-out gate

`src/tune/tune.ts`:

1. Run the current configuration on the **train** split (30 filings).
2. Show Gemma its per-field accuracy, failed-check counts, and up to 12 wrong answers. Each wrong answer comes with the surrounding document text, so the model can see why it went wrong, for example by picking the prior-year column.
3. Gemma proposes a complete replacement list of general rules and option settings (repair on or off, drop ungrounded numbers on or off).
4. A deterministic guard drops any rule that mentions a training company's name or number, or a specific figure, so the loop cannot memorise the training set.
5. The candidate must not get worse on train, and must beat the best **dev** score (30 filings) by at least 0.5 percentage points. Otherwise it is discarded, and the next proposal is told it was rejected.
6. The **test** split (40 filings) is never seen by the loop. It is scored once with the baseline and once with the final configuration.

Only `prompts/*.json` changes. The code, the schema and the validators are fixed.

## Results

### Tagged filings: held-out test split

> **Dated and partly superseded.** This run is from 28 November 2026. On 29 November 2026 the net-current-assets validator was changed so that a net current assets figure above current assets minus creditors (for example because of a prepayments line) no longer fails a hard check. The validator pass rates, and the repair turns that depend on them, below were measured with the earlier check. The benchmark has not been re-run, so the figures below describe the code as it was on 28 November.

First full run: 28 November 2026, `gemma4:31b` on a Mac mini (M4 Pro, 64 GB), 100 filings from the 2026-10-02 daily file, split 30 train / 30 dev / 40 test. The numbers below are from the **held-out test split**: 40 documents, 453 scored fields. The tuning loop never saw it.

| Run | Docs | Fields scored | Field accuracy | Exact field match | All fields correct (doc) | Validator pass rate | Repairs used | Mean s/doc |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline (v0, no extra rules) | 40 | 453 | 98.5% (446/453) | 98.5% | 92.5% (37/40) | 87.5% (35/40) | 0.0% | 46.2 |
| Tuned (v2, accepted by the loop) | 40 | 453 | 98.7% (447/453) | 98.7% | 92.5% (37/40) | 92.5% (37/40) | 5.0% (2/40) | 54.4 |

**How to read this.** The baseline is already strong, so there was little headroom, and the improvement is small.

- Field accuracy moved from 446 to 447 correct fields out of 453, which is one field. With 40 documents that is within noise. The tuned configuration fixed three fields (one creditors-after-one-year, and net assets and equity on one document) and introduced two new errors (`currentAssets` on two documents).
- The validator pass rate rose from 35 to 37 documents. Both documents that changed were repaired by the validator-driven repair turn. In both, the baseline answer matched the filing's tags and failed a check because the filing's own figures do not reconcile. The repaired answer passes the checks but gives a wrong `currentAssets`. So a higher validator pass rate does not mean higher accuracy. The checks are a flag for review, not a proof of correctness, and repair should be read as "makes the numbers consistent", not "makes them right".
- The number of documents with every field correct did not change (37 of 40).

**Tuning loop** (4 iterations on train and dev; dev is 30 documents, 340 scored fields):

| Iteration | Candidate | Train | Dev | Decision |
|---:|---|---:|---:|---|
| baseline | v0 | 97.1% | 92.9% | - |
| 1 | v1 | 97.4% | 93.2% | rejected (needs +0.5 points) |
| 2 | v2 | 97.4% | 93.5% | **accepted** |
| 3 | v3 | 97.4% | 93.2% | rejected |
| 4 | v4 | 97.4% | 92.9% | rejected |

Only one of four proposals cleared the gate, and it did so by two fields on the dev split (0.6 points). The accepted configuration has six general rules and turns repair on (see [`prompts/tuned.json`](prompts/tuned.json)). The loop gives a working, auditable mechanism, not a large gain on this data.

**Run time.** Baseline plus tuning on train and dev took 271.6 minutes, the baseline test run 30.8 minutes and the tuned test run 36.3 minutes, for 338.8 minutes of wall clock in total. The tuned configuration is slower (54.4 against 46.2 seconds per document) because of the extra repair turns and longer prompt.

Full tables: [`reports/RESULTS.md`](reports/RESULTS.md). Machine-readable: [`reports/benchmark.json`](reports/benchmark.json), [`reports/tuning.json`](reports/tuning.json), and per-document scores in [`reports/test-documents.json`](reports/test-documents.json). Those contain file identifiers and scores only, with no names or extracted values. A one-page summary is in [`reports/index.html`](reports/index.html).

**Metrics.** *Field accuracy* is the share of (document, field) pairs that are correct, counting only fields that the filing actually tags. Money values count as correct within £1 or 0.5%, names after normalisation (case, "Ltd" and "Limited"), and directors when every tagged director is found. *Exact field match* needs the identical value. *All fields correct* is the share of documents with no error at all. *Validator pass rate* is the share of documents whose final answer passes every hard check.

### Scanned filings: 64 documents, vision against OCR text

Both routes run `gemma4:31b` on the same 64 image-only filings, with several pages sent in one request. Truth is the comparative column of the following year's tagged filing, which does not always match what was printed (reclassified lines, zeroed columns). **Raw** scores count every truth field and so understate the model. **Adjusted** scores leave out a truth field when its value is not found in the OCR text and neither route reproduced it, which overstates the model slightly. The real figure lies between them.

| | Vision | OCR text to Gemma |
|---|---|---|
| Primary-field accuracy, raw | 477/529 = 90.2% | 466/529 = 88.1% |
| Primary-field accuracy, adjusted | 477/502 = 95.0% | 466/502 = 92.8% |
| All-field accuracy, raw | 556/621 = 89.5% | 545/621 = 87.8% |
| All-field accuracy, adjusted | 556/589 = 94.4% | 545/589 = 92.5% |
| Documents with every primary field correct (raw) | 43/64 | 41/64 |
| Documents with every field correct (raw) | 35/64 | 35/64 |
| Validators pass | 63/64 | 60/64 |
| Parse failures | 0 | 0 |
| Mean seconds per document | 62.2 | 58.2 |

Vision is the recommended default, narrowly. It was ahead on the primary fields (it won 14 fields and lost 3 against OCR), on validator passes and on scans where tesseract fails outright, at about 4 seconds (7%) more per document. Sending several pages instead of only the balance-sheet page raised all-field accuracy on the original 12 documents from 88.7-90.6% to 95.3% with no extra time per document. Profit and turnover have only 3 scored fields, so they are untested. Method, per-field results, failure categories and every limit are in [`reports/SPIKE.md`](reports/SPIKE.md); the aggregate scores per document (sequential ids only) are in [`reports/spike-scanned.json`](reports/spike-scanned.json).

## Limitations

- **Truth contamination in the scanned set.** The next year's comparative can differ from the scan. 12 of 64 documents have at least one truth field the evidence cannot confirm. Only a small number of pages were checked by eye.
- **Small samples, one model, one run each.** The tagged benchmark has 40 test documents (453 fields; one field is about 0.2 percentage points, so the baseline-versus-tuned difference is noise). The scanned set has 64 documents. `gemma4:26b` and `gemma4:12b` have not been compared.
- **Selection.** The tagged sample is one day's filings, filtered to documents that fit an 8k context. The scanned set covers companies registered before about 2014, found through web filing histories. Group accounts are skipped.
- **Ground truth is the filer's tagging.** Tags occasionally disagree with the page, for example a figure tagged without the sign shown on screen. Those cases count against the model.
- **Repair can trade accuracy for consistency.** When a filing's own figures do not reconcile, the repair turn can make the checks pass by changing a correct value. A validator pass is a flag for review, not proof of correctness.
- **Weak spots.** Average employees was the least accurate field on scans (21 of 32 on both routes). Profit and turnover were barely exercised on scans.
- **Speed.** About 46 to 62 seconds per document for a 31B model on one Mac mini. That suits batch work, not interactive use.

## Roadmap

- A first-class command for scanned PDFs (`ukfx extract-scan file.pdf`) that runs the page choice, the vision route and the validators end to end. Today the scanned route is an evaluation harness, not a product command.
- A human-verified scanned test set, so truth does not depend on the next year's comparative.
- Use disagreement between the vision and OCR routes as a review flag, and measure how many errors it catches.
- Compare `gemma4:26b` and `gemma4:12b` against `31b`, for cost and accuracy.
- Re-run the tagged benchmark with the current validators.
- Cover profit and loss, turnover, group accounts and larger documents.

## Why local Gemma

- **Privacy.** Accounts, bank statements and management packs are often confidential before they are filed. A local model means nothing leaves the machine and nothing is logged by a third party.
- **Cost.** £0 per document. The whole benchmark (about 340 minutes of model time) ran on a Mac mini (M4 Pro, 64 GB).
- **Control.** A pinned local model with `temperature: 0` and a fixed seed gives repeatable runs, and the eval cache relies on that.

## Project layout

```
src/
  ixbrl/      iXBRL parser and ground-truth mapping
  data/       bulk download, seeded sampling, pinned restore
  gemma/      Ollama client (the only model interface)
  extract/    prompts, normaliser, extraction and repair
  validate/   accounting validators
  eval/       scoring and eval runner (with an on-disk cache)
  tune/       self-improving loop
  report/     markdown and HTML reports
  spike/      scanned-accounts experiment: discovery, page choice, rendering, runs
prompts/      baseline.json and tuned.json (the only things the tuning loop changes)
reports/      committed results (scores and identifiers only)
scripts/      benchmark and scanned-experiment runners
test/         unit tests, with a synthetic iXBRL fixture
```

The sample is pinned: `data/sample-manifest.json` lists the 100 tagged filings with their split and SHA-256. Companies House keeps daily files online for 60 days, after which they move to its monthly archive. Downloaded filings, scanned PDFs, images and raw model outputs live under `data/`, which is ignored by git apart from that manifest.

## Data and licence

Source data is the [Companies House Accounts Data Product](https://download.companieshouse.gov.uk/en_accountsdata.html). Companies House says it "imposes no rules or requirements on how the information on the public register is used"; see [Companies House data products](https://www.gov.uk/guidance/companies-house-data-products) and its [public task and Crown copyright statement](https://www.gov.uk/government/publications/companies-house-accreditation-to-information-fair-traders-scheme/public-task-copyright-and-crown-copyright). Companies House's own guidance and website text are Crown copyright under the Open Government Licence v3.0. Register data is made available under section 47 of the Copyright, Designs and Patents Act 1988 instead. Source: Companies House. This project is not endorsed by Companies House.

The repository does not include filings. It ships a download script and a pinned manifest of bulk-file names (which contain public company numbers) and checksums. Committed reports contain file identifiers and scores only, with no company names, director names or extracted figures; the scanned-accounts report uses sequential ids. The test fixture is a fictional company.

Code: MIT, see [LICENSE](LICENSE).
