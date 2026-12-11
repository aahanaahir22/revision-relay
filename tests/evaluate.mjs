import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { audit, auditCase } from '../dist/engine.js';
import { classifyClause } from '../dist/semantic.js';
import { audit as oldAudit } from '../baseline/engine.js';
import { classify as oldClassify } from '../baseline/model.js';
import { cases, evaluationCases, updatedQuote, correctedOrder, sampleConfirmation } from '../dist/cases.js';
import { createCase, document, setDocuments, begin, complete, fail, addResolution, runKey } from '../dist/case-state.js';

const corpus = JSON.parse(await readFile(new URL('./evaluation-fixtures.json', import.meta.url), 'utf8'));
const sample = cases[0];
const docs = Object.fromEntries(await Promise.all(['quote', 'order', 'notes'].map(async kind =>
  [kind, await document(kind, sample[kind])])));
let state = setDocuments(createCase('evaluation', 'Signature run'), docs, 'Fixture');
async function commit(state, token) {
  const key = await runKey(state);
  const pending = begin(state, key, token);
  return complete(pending, token, key, auditCase(pending));
}

state = await commit(state, 'initial');
state = setDocuments(state, { ...state.docs, order: await document('order', correctedOrder) }, 'Correction');
state = await commit(state, 'correction');
state = addResolution(state, state.current.findings.find(f => f.intent === 'condition').id, sampleConfirmation);
state = await commit(state, 'confirmation');
const prior = state.current;
state = setDocuments(state, { ...state.docs, quote: await document('quote', updatedQuote) }, 'Revision 5');
const staleBeforeRun = state.current === null && state.events.at(-1).type === 'superseded';
const failedKey = await runKey(state);
state = fail(begin(state, failedKey, 'interrupted'), 'interrupted', 'Reproducible evaluation drill');
const recovered = await commit(state, 'retry');
const recovery = recovered.current.retry === 1 &&
  recovered.decisions.filter(result => result.key === failedKey).length === 1;
const staleReopened = staleBeforeRun && prior.decision === 'ready' &&
  recovered.current.decision === 'hold' && recovered.current.quoteRevision === '5';

function totalsOnly(result) {
  if (!result.approvedTotal || !result.orderTotal) return 'review';
  return result.approvedTotal.currency === result.orderTotal.currency &&
    result.approvedTotal.cents === result.orderTotal.cents ? 'ready' : 'hold';
}
let validEvidence = 0;
let allEvidence = 0;
function scoreEvidence(row, run) {
  for (const finding of run.findings) {
    for (const evidence of finding.evidence) {
      allEvidence++;
      if (row[evidence.kind].split(/\r?\n/)[evidence.line - 1] === evidence.text) validEvidence++;
    }
  }
}
const routes = evaluationCases.map(row => {
  const upgraded = audit(row);
  scoreEvidence(row, upgraded);
  return { id: row.id, expected: row.expected, totals: totalsOnly(upgraded),
    baseline: oldAudit(row).decision, upgraded: upgraded.decision };
});
const revisionFive = { ...sample, quote: updatedQuote, order: correctedOrder };
scoreEvidence(revisionFive, recovered.current);
routes.push({ id: 'late-approved-revision', expected: 'hold', totals: totalsOnly(recovered.current),
  baseline: oldAudit({ ...sample, quote: sample.quote, order: correctedOrder, notes: '' }).decision,
  upgraded: recovered.current.decision });
const routing = Object.fromEntries(['totals', 'baseline', 'upgraded'].map(key => [key, {
  matched: routes.filter(row => row[key] === row.expected).length, total: routes.length,
  incorrectReady: routes.filter(row => row[key] === 'ready' && row.expected !== 'ready').length,
  unnecessaryHold: routes.filter(row => row[key] === 'hold' && row.expected !== 'hold').length
}]));
const caseNotes = corpus.notes.map(([text, expected]) => ({
  text, expected, baseline: oldClassify(text).label, upgraded: classifyClause(text).label
}));
const notes = Object.fromEntries(['baseline', 'upgraded'].map(key => [key, {
  matched: caseNotes.filter(row => row[key] === row.expected).length,
  abstentions: caseNotes.filter(row => row[key] === 'uncertain').length, total: caseNotes.length
}]));
const warm = [];
for (let i = 0; i < 30; i++) for (const example of evaluationCases) warm.push(audit(example).elapsedMs);
const cold = Array.from({ length: 5 }, () => {
  const before = performance.now();
  const processResult = spawnSync(process.execPath, ['--input-type=module', '-e',
    "import {audit} from './dist/engine.js'; import {cases} from './dist/cases.js'; audit(cases[0]);"]);
  if (processResult.status !== 0) throw new Error('Cold startup failed');
  return performance.now() - before;
});
const stats = values => {
  const ordered = [...values].sort((a, b) => a - b);
  return { samples: values.length, p95Ms: Number(ordered[Math.ceil(.95 * values.length) - 1].toFixed(3)) };
};
console.log(JSON.stringify({
  corpus: corpus.version, data: 'Synthetic authored document fixtures and independently authored note phrases',
  routing, routes, notes, noteLabels: caseNotes,
  evidence: { valid: validEvidence, total: allEvidence },
  lifecycle: { staleReopened, retryProducesOneResult: recovery },
  runtime: { node: process.version, warmEngine: stats(warm), coldProcessAndEngine: stats(cold) }
}, null, 2));
if (!staleReopened || !recovery || validEvidence !== allEvidence) process.exitCode = 1;
