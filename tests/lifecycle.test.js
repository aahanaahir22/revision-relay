import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { audit, auditCase, extract } from '../dist/engine.js';
import { MODEL, POLICY, document, createCase, setDocuments, addResolution, refreshPolicy,
  runKey, begin, complete, fail, report } from '../dist/case-state.js';
import { cases, correctedOrder, updatedQuote, sampleConfirmation, evaluationCases } from '../dist/cases.js';

const sample = cases[0];
async function setup(example = sample) {
  const docs = Object.fromEntries(await Promise.all(['quote', 'order', 'notes'].map(async kind =>
    [kind, await document(kind, example[kind])])));
  return setDocuments(createCase(example.id, example.name), docs, 'Loaded.');
}
async function run(state, token = 'test') {
  const key = await runKey(state);
  const pending = begin(state, key, token);
  return complete(pending, token, key, auditCase(pending));
}

for (const scenario of evaluationCases) {
  test('routes ' + scenario.id, () => {
    const result = audit(scenario);
    assert.equal(result.decision, scenario.expected);
    assert.equal(result.trace.length, 7);
    for (const finding of result.findings) {
      for (const source of finding.evidence) {
        const input = { Quote: scenario.quote, 'Purchase order': scenario.order, 'Buyer notes': scenario.notes };
        assert.equal(source.text, input[source.document].split(/\r?\n/)[source.line - 1]);
        if (source.span) assert.equal(source.text.slice(source.column - 1, source.column - 1 + source.span.length), source.span);
      }
    }
  });
}

test('signature demo: hold, preview, confirmation, new revision reopens', async () => {
  let state = await run(await setup());
  assert.equal(state.current.decision, 'hold');
  assert.deepEqual(state.current.approvedTotal, { cents: 500000, currency: 'USD' });
  assert.deepEqual(state.current.orderTotal, state.current.approvedTotal);
  const previewPO = await document('order', state.current.correctedOrder);
  const preview = auditCase({ ...state, docs: { ...state.docs, order: previewPO } });
  assert.equal(preview.decision, 'review');
  assert.equal(state.decisions.length, 1);
  const original = state.current;
  state = setDocuments(state, { ...state.docs, order: await document('order', correctedOrder) }, 'Corrected PO');
  assert.equal(state.current, null);
  state = await run(state);
  assert.equal(state.current.decision, 'review');
  const condition = state.current.findings.find(f => f.intent === 'condition');
  assert.equal(condition.model.label, 'delivery');
  state = addResolution(state, condition.id, sampleConfirmation);
  assert.equal(addResolution(state, condition.id, sampleConfirmation), state);
  state = await run(state);
  assert.equal(state.current.decision, 'ready');
  assert.equal(state.current.findings[0].resolved, true);
  const ready = state.current;
  state = setDocuments(state, { ...state.docs, quote: await document('quote', updatedQuote) }, 'Revision 5 approved');
  assert.equal(state.current, null);
  assert.equal(state.resolutions.length, 0);
  assert.equal(state.events.at(-1).type, 'superseded');
  state = await run(state);
  assert.equal(state.current.decision, 'hold');
  assert.equal(state.current.quoteRevision, '5');
  assert.ok(state.current.findings.some(f => f.code === 'field-delivery'));
  assert.ok(state.decisions.some(run => run.key === ready.key));
  assert.ok(state.documents[original.versions.order]);
});

test('stale concurrent results and duplicate completions cannot change latest outcome', async () => {
  let state = await setup();
  const key = await runKey(state);
  const old = begin(state, key, 'old-tab');
  assert.equal(begin(old, key, 'double-click'), old);
  const output = auditCase(old);
  state = setDocuments(old, { ...old.docs, quote: await document('quote', updatedQuote) }, 'Revision 5');
  state = await run(state, 'new-tab');
  assert.equal(complete(state, 'old-tab', key, output), state);
  assert.equal(complete(state, 'old-tab', key, output), state);
  assert.equal(state.current.quoteRevision, '5');
});

test('interruption persists through serialization; retry has one result', async () => {
  let state = await setup();
  const key = await runKey(state);
  state = begin(state, key, 'worker-1');
  state = JSON.parse(JSON.stringify(fail(state, 'worker-1', 'Worker interrupted.')));
  assert.equal(state.error.key, key);
  state = await run(state, 'worker-2');
  assert.equal(state.current.retry, 1);
  assert.equal(state.decisions.length, 1);
  assert.equal(begin(state, key, 'worker-3'), state);
});

test('policy, model, and exact inputs are bound to result', async () => {
  const state = await setup();
  const key = await runKey(state);
  const pending = begin(state, key, '1');
  const result = auditCase(pending);
  assert.equal(result.policy, POLICY);
  assert.equal(result.model, MODEL);
  assert.equal(complete(pending, '1', key, { ...result, model: 'later' }), pending);
  assert.equal(complete(pending, '1', key, { ...result, versions: {} }), pending);
  assert.equal(await runKey(pending), key);
});

test('run equality is independent of measured elapsed times', async () => {
  const state = await setup();
  const one = auditCase(state);
  const two = auditCase(state);
  assert.deepEqual(one.findings, two.findings);
  assert.equal(one.decision, two.decision);
});

test('default export redacts source text, identifiers and reviewer notes', async () => {
  const state = await run(await setup());
  const publicReport = JSON.stringify(report(state.current));
  assert.doesNotMatch(publicReport, /PO-6021|Q-714|BEAR-24|warehouse/);
  assert.equal(report(state.current).documentFingerprints.quote.length, 64);
  assert.match(JSON.stringify(report(state.current, true)), /Q-714|BEAR-24/);
});

test('CSV preserves original row evidence and supported unit normalization', () => {
  const header = sample.quote.split('\n').filter(line => !line.startsWith('Item')).join('\n');
  const csv = 'sku,quantity,unit,unit_price\n"bear-24",120,ea,25.00\nSEAL-11,50,EA,40.00';
  const result = audit({ ...sample, quote: header, quoteCsv: csv });
  const match = result.findings.find(f => f.id === 'BEAR-24-quantity');
  assert.equal(match.evidence[0].location, 'Row 2');
  assert.equal(match.evidence[0].text, '"bear-24",120,ea,25.00');
  assert.equal(result.approvedTotal.cents, 500000);
  const invalid = extract('quote', header, csv.replace('120,ea', '120,crates'));
  assert.ok(invalid.issues.some(issue => issue.code === 'invalid-item'));
});

test('same-number conflicting quote copies abstain on revision resolution', async () => {
  let state = await setup();
  state = setDocuments(state, { ...state.docs, quote: await document('quote', sample.quote
    .replace('2027-01-22', '2027-01-25')) }, 'New copy, same version number');
  const outcome = auditCase(state);
  assert.equal(outcome.decision, 'review');
  assert.equal(outcome.comparisonSkipped, true);
  assert.ok(outcome.findings.some(issue => issue.code === 'ambiguous-revision'));
});

test('explicit units cannot be silently converted', () => {
  const result = audit({ ...sample, order: correctedOrder.replace('120 | 25.00', '120 | CASE | 25.00'), notes: '' });
  assert.equal(result.decision, 'hold');
  assert.ok(result.findings.some(issue => issue.code === 'line-unit'));
});

test('buyer notes preserve multiple intents and negation', () => {
  const input = 'Do not ship until the warehouse opens; change the payment terms before invoicing.';
  const result = audit({ ...sample, order: correctedOrder, notes: input });
  assert.equal(result.findings.length, 2);
  assert.equal(result.findings[0].intent, 'condition');
  assert.equal(result.findings[0].negated, true);
  assert.equal(result.findings[1].model.label, 'billing');
  assert.ok(result.findings.every(f => f.evidence[0].text === input));
});

test('unsupported input and oversized text go to a visible error', () => {
  assert.throws(() => audit({ ...sample, quote: ' ' }), /Add both/);
  assert.throws(() => audit({ ...sample, notes: 'x'.repeat(6001) }), /6,000/);
});

test('real worker emits a checkpoint, continues, and completes with current fingerprints', async () => {
  const entry = new URL('../dist/worker.js', import.meta.url).href;
  const shim = `
    import { parentPort } from 'node:worker_threads';
    globalThis.self = {
      addEventListener(event, receive) { parentPort.on('message', data => receive({ data })); },
      postMessage(data) { parentPort.postMessage(data); }
    };
    await import(${JSON.stringify(entry)});
  `;
  const state = await setup();
  const worker = new Worker(new URL('data:text/javascript,' + encodeURIComponent(shim)));
  try {
    const messages = await new Promise((resolve, reject) => {
      const events = [];
      worker.once('error', reject);
      worker.on('message', data => {
        events.push(data);
        if (data.type === 'checkpoint') worker.postMessage({ type: 'continue', token: 'test' });
        if (data.type === 'error') reject(new Error(data.error));
        if (data.type === 'complete') resolve(events);
      });
      worker.postMessage({ type: 'start', token: 'test', state });
    });
    assert.equal(messages[0].type, 'checkpoint');
    assert.equal(messages.lastIndexOf(messages.at(-1)), 8);
    assert.equal(messages.at(-1).result.versions.quote, state.docs.quote.version);
    assert.equal(messages.at(-1).result.decision, 'hold');
  } finally { await worker.terminate(); }
});

test('cannot clear an order by resubmitting a known superseded quote', async () => {
  let state = await run(await setup({ ...sample, order: correctedOrder, notes: '' }));
  assert.equal(state.current.decision, 'ready');
  const previous = state.docs.quote;
  state = setDocuments(state, { ...state.docs, quote: await document('quote', updatedQuote) }, 'Revision 5');
  state = setDocuments(state, { ...state.docs, quote: previous }, 'Older quote re-uploaded');
  state = await run(state, 'retry-old-revision');
  const result = state.current;
  assert.equal(result.decision, 'review');
  assert.ok(result.findings.some(finding => finding.code === 'newer-revision'));
});

test('a policy version upgrade keeps the old review in history and invalidates its current status', async () => {
  const state = await run(await setup());
  const prior = { ...state.current, policy: 'relay-policy/1.0' };
  const upgraded = refreshPolicy({ ...state, current: prior, decisions: [prior] });
  assert.equal(upgraded.current, null);
  assert.equal(upgraded.decisions[0], prior);
  assert.equal(upgraded.events.at(-1).type, 'superseded');
});
