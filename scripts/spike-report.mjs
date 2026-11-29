// Builds reports/spike-scanned.json from local (gitignored) spike results.
// Committed ids are sequential (s001...). The mapping to companies stays in data/spike/idmap.json (gitignored).
// The output holds sequential ids, file hashes, counts and scores only: no names, numbers or truth values.
import fs from "node:fs";
import { MONEY_FIELDS } from "../dist/schema.js";
import { valueInText } from "../dist/spike/classify.js";

const PRIMARY = new Set(["periodEnd", ...MONEY_FIELDS]);
const UNREACHABLE = "truth-not-in-document";
const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : null);
const root = new URL("..", import.meta.url).pathname;
const prepared = JSON.parse(fs.readFileSync(`${root}data/spike/prepared.json`, "utf8"));
const labels = (process.argv[2] ?? "gemma4-31b-vision-multi,gemma4-31b-ocr-multi").split(",");
const results = Object.fromEntries(
  labels.map((l) => [l, JSON.parse(fs.readFileSync(`${root}data/spike/results/${l}.json`, "utf8"))]),
);

// "Adjusted" scores leave out truth fields that cannot be confirmed from the scan: the value is not found in the
// document's OCR text AND neither route reproduced it. A value that either route read correctly is proof it is
// printed, so it stays in. The set is the same for every route, so routes are scored on identical fields.
function reachableSets(prepared, routeResults) {
  const out = new Map();
  for (const p of prepared) {
    const all = JSON.parse(fs.readFileSync(p.allOcrPath, "utf8")).join("\n");
    const sent = Object.values(p.ocrText)
      .map((f) => fs.readFileSync(f, "utf8"))
      .join("\n");
    const text = `${all}\n${sent}`;
    const readByARoute = (f) =>
      routeResults.some((rs) => rs.find((r) => r.idHash === p.idHash)?.fields[f] === true);
    out.set(
      p.idHash,
      new Set(Object.entries(p.truth).filter(([f, v]) => valueInText(f, v, text) || readByARoute(f)).map(([f]) => f)),
    );
  }
  return out;
}

function adjust(rs, reachable, extraExclude = () => false) {
  let primaryScored = 0;
  let primaryCorrect = 0;
  let allScored = 0;
  let allCorrect = 0;
  let docsAllPrimary = 0;
  let docsAll = 0;
  for (const r of rs) {
    const ok = reachable.get(r.idHash);
    let pS = 0;
    let pC = 0;
    let aS = 0;
    let aC = 0;
    for (const [f, correct] of Object.entries(r.fields)) {
      if (!ok.has(f) || extraExclude(r.idHash, f)) continue;
      aS++;
      if (correct) aC++;
      if (PRIMARY.has(f)) {
        pS++;
        if (correct) pC++;
      }
    }
    primaryScored += pS;
    primaryCorrect += pC;
    allScored += aS;
    allCorrect += aC;
    if (pC === pS) docsAllPrimary++;
    if (aC === aS) docsAll++;
  }
  return {
    primaryScored,
    primaryCorrect,
    primaryAccuracyPct: pct(primaryCorrect, primaryScored),
    allScored,
    allCorrect,
    allAccuracyPct: pct(allCorrect, allScored),
    docsAllPrimaryCorrect: docsAllPrimary,
    docsAllCorrect: docsAll,
  };
}

function contamination(prepared, reachable) {
  let scored = 0;
  let unreachable = 0;
  let primaryScored = 0;
  let primaryUnreachable = 0;
  let docsWith = 0;
  let docsMostly = 0;
  const byField = {};
  for (const p of prepared) {
    const ok = reachable.get(p.idHash);
    const fields = Object.keys(p.truth);
    const bad = fields.filter((f) => !ok.has(f));
    scored += fields.length;
    unreachable += bad.length;
    primaryScored += fields.filter((f) => PRIMARY.has(f)).length;
    primaryUnreachable += bad.filter((f) => PRIMARY.has(f)).length;
    if (bad.length) docsWith++;
    if (bad.length >= fields.length / 2) docsMostly++;
    for (const f of bad) byField[f] = (byField[f] ?? 0) + 1;
  }
  return { truthFields: scored, unreachableFields: unreachable, primaryTruthFields: primaryScored, primaryUnreachable, docsWithUnreachable: docsWith, docsMostlyUnreachable: docsMostly, unreachableByField: byField };
}


// Fields on which every route returned the same non-null value that differs from truth. Either the truth is
// contaminated (the following year's comparative was reclassified or restated) or the model errs the same way
// every time. Reported as a stricter adjustment, not as the headline.
function agreedWrongSet(routeResults) {
  const set = new Set();
  const [first, ...rest] = routeResults;
  for (const r of first.results) {
    for (const w of r.wrong) {
      if (w.predicted === null || w.predicted === undefined) continue;
      const same = rest.every((o) => o.results.find((x) => x.idHash === r.idHash)?.wrong.some((x) => x.field === w.field && x.predicted === w.predicted));
      if (same) set.add(`${r.idHash}:${w.field}`);
    }
  }
  return set;
}

// Truth is 0 (a nil line) and the model returned nothing for a blank line.
function nilBlank(rs) {
  const wrong = rs.flatMap((r) => r.wrong).filter((w) => w.truth === 0 && (w.predicted === null || w.predicted === undefined));
  return { fields: wrong.length, primaryFields: wrong.filter((w) => PRIMARY.has(w.field)).length };
}

function failureByField(rs) {
  const out = {};
  for (const r of rs)
    for (const w of r.wrong) {
      const f = (out[w.field] ??= {});
      f[w.category] = (f[w.category] ?? 0) + 1;
    }
  return out;
}

// Single-page spike (first 12 documents) against the multi-page runs on the same documents.
function singleVsMulti(prepared, reachable, multi) {
  const files = { "vision-120dpi-single": "gemma4-31b-vision-120", "vision-200dpi-single": "gemma4-31b-vision-200", "ocr-single": "gemma4-31b-ocr" };
  if (!Object.values(files).every((f) => fs.existsSync(`${root}data/spike/results/${f}.json`))) return null;
  const ids = JSON.parse(fs.readFileSync(`${root}data/spike/candidates-phase1.json`, "utf8")).map((c) => c.idHash);
  const truthOf = new Map(prepared.map((p) => [p.idHash, p.truth]));
  const row = (label, rs) => {
    // The single-page results predate per-field flags: every truth field is scored, so rebuild them from the wrong list.
    const sub = rs
      .filter((r) => ids.includes(r.idHash))
      .map((r) => ({
        ...r,
        fields: r.fields ?? Object.fromEntries(Object.keys(truthOf.get(r.idHash)).map((f) => [f, !r.wrong.some((w) => w.field === f)])),
      }));
    const sum = (f) => sub.reduce((a, r) => a + f(r), 0);
    return {
      label,
      docs: sub.length,
      primary: `${sum((r) => r.primaryCorrect)}/${sum((r) => r.primaryScored)}`,
      primaryPct: pct(sum((r) => r.primaryCorrect), sum((r) => r.primaryScored)),
      all: `${sum((r) => r.allCorrect)}/${sum((r) => r.allScored)}`,
      allPct: pct(sum((r) => r.allCorrect), sum((r) => r.allScored)),
      docsAllPrimary: sub.filter((r) => r.primaryCorrect === r.primaryScored).length,
      docsAll: sub.filter((r) => r.allCorrect === r.allScored).length,
      validatorPass: sub.filter((r) => r.validatorsPassed).length,
      meanSeconds: Math.round((sum((r) => r.seconds) / sub.length) * 10) / 10,
      adjusted: adjust(sub, reachable),
    };
  };
  const rows = Object.entries(files).map(([label, f]) => row(label, JSON.parse(fs.readFileSync(`${root}data/spike/results/${f}.json`, "utf8")).results));
  for (const [l, r] of Object.entries(multi)) rows.push(row(l.replace("gemma4-31b-", "") , r.results));
  return rows;
}

const seq = new Map(prepared.map((p, i) => [p.idHash, `s${String(i + 1).padStart(3, "0")}`]));
fs.writeFileSync(
  `${root}data/spike/idmap.json`,
  JSON.stringify(Object.fromEntries([...seq.entries()].map(([hash, id]) => [id, hash])), null, 2),
);
const count = (xs) => Object.fromEntries([...xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map())].sort());
const scanned = prepared.filter((p) => !p.hasTextLayer);
const agreed = agreedWrongSet(labels.map((l) => results[l]));
const reachable = reachableSets(scanned, labels.map((l) => results[l].results));
const out = {
  note: "Aggregate scores only. Truth is the comparative column of the following year's iXBRL. Ids are sequential; the mapping is kept locally.",
  sample: {
    candidates: prepared.length,
    scanned: scanned.length,
    withTextLayer: prepared.length - scanned.length,
    byYear: count(scanned.map((p) => p.priorPeriodEnd.slice(0, 4))),
    byAccountsType: count(scanned.map((p) => p.accountsType)),
    meanPages: Math.round((scanned.reduce((a, p) => a + p.pages, 0) / scanned.length) * 10) / 10,
    meanPagesSent: Math.round((scanned.reduce((a, p) => a + p.sentPages.length, 0) / scanned.length) * 10) / 10,
    documents: prepared.map((p) => ({
      id: seq.get(p.idHash),
      accountsType: p.accountsType,
      year: Number(p.priorPeriodEnd.slice(0, 4)),
      pages: p.pages,
      hasTextLayer: p.hasTextLayer,
      sentPages: p.sentPages.length,
      roles: Object.values(p.roles),
      truthFields: Object.keys(p.truth).length,
      pdfSha256: p.pdfSha256,
      nextSha256: p.nextSha256,
    })),
  },
  truthContamination: { ...contamination(scanned, reachable), agreedWrongFields: agreed.size },
  agreedWrongByField: Object.fromEntries([...agreed].map((k) => k.split(":")[1]).reduce((m, f) => m.set(f, (m.get(f) ?? 0) + 1), new Map())),
  singleVsMultiFirst12: singleVsMulti(scanned, reachable, results),
  conditions: labels.map((l) => ({
    ...results[l].summary,
    adjusted: adjust(results[l].results, reachable),
    adjustedStrict: adjust(results[l].results, reachable, (id, f) => agreed.has(`${id}:${f}`)),
    nilBlank: nilBlank(results[l].results),
    failureByField: failureByField(results[l].results),
    perDocument: results[l].results.map((r) => ({
      id: seq.get(r.idHash),
      primary: `${r.primaryCorrect}/${r.primaryScored}`,
      all: `${r.allCorrect}/${r.allScored}`,
      validatorsPassed: r.validatorsPassed,
      seconds: Math.round(r.seconds * 10) / 10,
      wrong: r.wrong.map((w) => ({ field: w.field, category: w.category })),
    })),
  })),
};
fs.writeFileSync(`${root}reports/spike-scanned.json`, JSON.stringify(out, null, 2) + "\n");
console.log("wrote reports/spike-scanned.json");
