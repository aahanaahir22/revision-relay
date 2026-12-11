import { cases, updatedQuote } from './cases.js';
import { verifyQuote, RECEIPT_LIMIT } from './receipt.js';

const el = id => document.getElementById(id);
let sample;
let pdfLines = [];
function reset() {
  el('verify-error').hidden = true;
  el('verify-result').hidden = true;
}
function error(message) {
  el('verify-error').textContent = message;
  el('verify-error').hidden = false;
}
function loadQuote(text) {
  pdfLines = [];
  el('current-quote').value = text;
  el('current-csv').value = '';
  reset();
}
el('current-quote').addEventListener('input', () => { pdfLines = []; reset(); });
el('current-csv').addEventListener('input', reset);
el('receipt-file').addEventListener('change', () => {
  sample = undefined;
  reset();
  el('selected-file').textContent = el('receipt-file').files[0]?.name ?? '';
});
el('load-r4').addEventListener('click', () => loadQuote(cases[0].quote));
el('load-r5').addEventListener('click', () => loadQuote(updatedQuote));
el('verify-pdf-file').addEventListener('change', async event => {
  const file = event.target.files[0];
  if (!file) return;
  reset();
  el('check-quote').disabled = true;
  try {
    const { readPdf } = await import('./pdf-intake.js');
    const result = await readPdf(file);
    loadQuote(result.text);
    pdfLines = result.pdfLines;
  } catch (failure) { error(failure.message); }
  finally { event.target.value = ''; el('check-quote').disabled = false; }
});
el('sample-receipt').addEventListener('click', async () => {
  reset();
  try {
    const response = await fetch(new URL('./sample-review-receipt.json', import.meta.url));
    if (!response.ok) throw new Error('The sample could not be loaded. Retry or upload a receipt.');
    sample = await response.text();
    el('receipt-file').value = '';
    el('selected-file').textContent = 'Synthetic revision 4 receipt loaded';
    loadQuote(cases[0].quote);
  } catch (failure) { error(failure.message); }
});
el('verify-form').addEventListener('submit', async event => {
  event.preventDefault();
  reset();
  el('check-quote').disabled = true;
  try {
    const file = el('receipt-file').files[0];
    if (!file && !sample) throw new Error('Choose a receipt or load the sample.');
    if (file && file.size > RECEIPT_LIMIT * 4) throw new Error('The receipt file is too large.');
    const outcome = await verifyQuote(file ? await file.text() : sample,
      el('current-quote').value, el('current-csv').value, pdfLines);
    const panel = el('verify-result');
    const title = document.createElement('h2');
    const detail = document.createElement('p');
    const original = document.createElement('p');
    title.textContent = outcome.title;
    detail.textContent = outcome.detail;
    original.textContent = 'Original review outcome: ' + ({ ready: 'Ready for team review',
      hold: 'Hold for correction', review: 'Review still open' })[outcome.receipt.decision];
    panel.replaceChildren(title, detail, original);
    panel.hidden = false;
  } catch (failure) { error(failure.message); }
  finally { el('check-quote').disabled = false; }
});
