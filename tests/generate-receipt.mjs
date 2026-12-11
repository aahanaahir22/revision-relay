import { document, createCase, setDocuments, runKey, begin, complete, addResolution } from '../dist/case-state.js';
import { auditCase } from '../dist/engine.js';
import { createReceipt } from '../dist/receipt.js';
import { cases, correctedOrder, sampleConfirmation } from '../dist/cases.js';

const docs = {
  quote: await document('quote', cases[0].quote),
  order: await document('order', correctedOrder),
  notes: await document('notes', cases[0].notes)
};
const run = async state => {
  const key = await runKey(state);
  const started = begin(state, key, 'sample');
  return complete(started, 'sample', key, auditCase(started));
};
let state = await run(setDocuments(createCase('sample-receipt', 'Sample receipt'), docs, 'Synthetic input'));
state = await run(addResolution(state, state.current.findings.find(finding => finding.confirmable).id, sampleConfirmation));
if (state.current?.decision !== 'ready') throw new Error('Expected the corrected sample to be ready for review.');
console.log(JSON.stringify(await createReceipt(state.current, 'current'), null, 2));
