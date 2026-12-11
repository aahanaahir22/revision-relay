import test from 'node:test';
import assert from 'node:assert/strict';
import { document, createCase, setDocuments, runKey, begin, complete, addResolution } from '../dist/case-state.js';
import { auditCase } from '../dist/engine.js';
import { assessConfirmation } from '../dist/confirmation.js';
import { createReceipt, readReceipt, verifyQuote } from '../dist/receipt.js';
import { cases, correctedOrder, updatedQuote, sampleConfirmation, staleConfirmation } from '../dist/cases.js';

const sample = cases[0];

async function createReview({ notes = sample.notes } = {}) {
  const docs = {
    quote: await document('quote', sample.quote),
    order: await document('order', correctedOrder), notes: await document('notes', notes)
  };
  const state = setDocuments(createCase('confirmation', 'Confirmation proof'), docs, 'Demo');
  return review(state);
}

async function review(state) {
  const key = await runKey(state);
  const pending = begin(state, key, 'test');
  return complete(pending, 'test', key, auditCase(pending));
}

test('a stale revision, wrong date, missing scope, negation, and contradictions cannot clear a shipping condition', async () => {
  const state = await createReview();
  const finding = state.current.findings.find(item => item.confirmable);
  assert.equal(state.current.statusTitle, 'Awaiting warehouse confirmation');
  const blockedReplies = [
    staleConfirmation,
    sampleConfirmation.replace('2027-01-22', '2027-01-29'),
    sampleConfirmation.replace('PO-6021', 'PO-4040'),
    sampleConfirmation.replace('Q-714', 'Q-999'),
    'Warehouse is open.',
    sampleConfirmation.replace('is open', 'is not open'),
    sampleConfirmation + ' Update: the clearance was withdrawn.',
    sampleConfirmation + ' For order PO-4040 and quote Q-999 revision 8 as well.',
    'The warehouse is open for ' + sampleConfirmation.split('2027')[0] + '2027-01-22 but this is provisional.'
  ];
  for (const reply of blockedReplies) {
    assert.equal(assessConfirmation(finding.requirement, reply).accepted, false, reply);
    assert.equal(addResolution(state, finding.id, reply), state, reply);
  }
  assert.equal(assessConfirmation(finding.requirement, sampleConfirmation).accepted, true);
  const cleared = await review(addResolution(state, finding.id, sampleConfirmation));
  assert.equal(cleared.current.decision, 'ready');
  assert.equal(cleared.current.findings[0].resolution.authority, 'reviewer-asserted');
});

test('procurement sign-off is named and can only be recorded for this order and revision', async () => {
  const state = await createReview({ notes: 'Please wait for final sign off from procurement.' });
  assert.equal(state.current.statusTitle, 'Awaiting procurement sign-off');
  const finding = state.current.findings[0];
  const reply = 'For PO-6021 and quote Q-714 revision 4. Procurement has signed off.';
  assert.equal(assessConfirmation(finding.requirement, reply).accepted, true);
  assert.equal(assessConfirmation(finding.requirement, reply.replace('signed off', 'not signed off')).accepted, false);
  assert.equal((await review(addResolution(state, finding.id, reply))).current.decision, 'ready');
});

test('a scoped buyer reply cannot clear a separate quantity or delivery mismatch', async () => {
  const state = await createReview();
  const mismatch = setDocuments(state, { ...state.docs, order: await document('order', sample.order) }, 'Wrong PO');
  const held = await review(mismatch);
  const condition = held.current.findings.find(item => item.confirmable);
  const resolved = await review(addResolution(held, condition.id, sampleConfirmation));
  assert.equal(resolved.current.decision, 'hold');
  assert.ok(resolved.current.findings.some(item => item.code === 'line-quantity'));
});

test('portable receipt distinguishes a matching quote, superseded quote, and altered outcome', async () => {
  let state = await createReview();
  state = await review(addResolution(state, state.current.findings[0].id, sampleConfirmation));
  const receipt = await createReceipt(state.current, 'current');
  assert.doesNotMatch(JSON.stringify(receipt), /PO-6021|Q-714|warehouse.*is open/);
  const reordered = JSON.stringify(Object.fromEntries(Object.entries(receipt).reverse()));
  assert.equal((await verifyQuote(reordered, sample.quote)).code, 'matched');
  assert.equal((await verifyQuote(reordered, updatedQuote)).code, 'different-quote');
  assert.equal((await verifyQuote(JSON.stringify(await createReceipt(state.current, 'historical')), sample.quote)).code, 'historical');
  await assert.rejects(readReceipt(JSON.stringify({ ...receipt, decision: 'hold' })), /checksum/);
  await assert.rejects(readReceipt('{"extra":123}'), /format/);
  await assert.rejects(readReceipt('x'.repeat(240001)), /240,000/);
  assert.equal((await verifyQuote(JSON.stringify(await createReceipt((await createReview()).current, 'current')),
    sample.quote)).code, 'open');
});

test('PDF source coordinates survive reconciliation and receipt comparison', async () => {
  const { pageLines } = await import('../dist/pdf-intake.js');
  const content = pageLines([
    { str: 'SKU', transform: [1, 0, 0, 1, 20, 100] },
    { str: 'Quantity Unit Unit Price', transform: [1, 0, 0, 1, 80, 100] },
    { str: 'BEAR-24 120 EA 25.00', transform: [1, 0, 0, 1, 20, 70] },
    { str: 'SEAL-11 50 EA 40.00', transform: [1, 0, 0, 1, 20, 50] }
  ]);
  assert.equal(content.length, 3);
  const quote = sample.quote.split('\n').slice(0, 4).concat(content).join('\n');
  const map = quote.split('\n').map((_, index) => index < 4 ?
    { page: 1, line: index + 1 } : { page: 2, line: index - 3 });
  const initial = await createReview();
  const docs = {
    ...initial.docs, quote: await document('quote', quote, '', map),
    order: await document('order', sample.order)
  };
  const state = await review(setDocuments(createCase('pdf', 'PDF sample'), docs, 'Imported'));
  const match = state.current.findings.find(finding => finding.id === 'BEAR-24-quantity');
  assert.equal(match.evidence[0].format, 'pdf');
  assert.equal(match.evidence[0].location, 'Page 2, line 2');
  assert.equal(match.evidence[0].text, 'BEAR-24 120 EA 25.00');
  const receipt = JSON.stringify(await createReceipt(state.current, 'current'));
  assert.equal((await verifyQuote(receipt, quote, '', map)).code, 'open');
  assert.equal((await verifyQuote(receipt, quote)).code, 'different-quote');
});
