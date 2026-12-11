import { fingerprint, document, report } from './case-state.js';

export const RECEIPT_LIMIT = 240000;
const hex = /^[a-f\d]{64}$/;
const verdicts = new Set(['hold', 'ready', 'review']);

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

async function digest(payload) {
  return fingerprint(canonical(payload));
}

export async function createReceipt(result, freshness, includeEvidence = false) {
  const payload = { ...report(result, includeEvidence), freshness, receiptVersion: 1 };
  return { ...payload, integrity: { algorithm: 'SHA-256', digest: await digest(payload) } };
}

export async function readReceipt(input) {
  if (typeof input !== 'string' || !input.trim() || input.length > RECEIPT_LIMIT) {
    throw new Error('Choose a Revision Relay JSON receipt under 240,000 characters.');
  }
  let data;
  try { data = JSON.parse(input); }
  catch { throw new Error('This file is not valid JSON. Export the receipt again.'); }
  const { integrity, ...payload } = data && typeof data === 'object' ? data : {};
  if (payload.receiptVersion !== 1 || !verdicts.has(payload.decision) ||
      !['current', 'historical'].includes(payload.freshness) ||
      !hex.test(payload.key ?? '') || !hex.test(payload.documentFingerprints?.quote ?? '') ||
      !hex.test(payload.documentFingerprints?.order ?? '') ||
      !hex.test(integrity?.digest ?? '') || integrity?.algorithm !== 'SHA-256') {
    throw new Error('This file does not match the Revision Relay receipt format.');
  }
  if (await digest(payload) !== integrity.digest) {
    throw new Error('The receipt checksum does not match. Request a fresh export before relying on its contents.');
  }
  return payload;
}

export async function verifyQuote(input, quote, csv = '', pdfLines = []) {
  const receipt = await readReceipt(input);
  if (!quote?.trim()) throw new Error('Paste the approved quote currently in use.');
  const current = await document('quote', quote, csv, pdfLines);
  if (receipt.documentFingerprints.quote !== current.version) {
    return { code: 'different-quote', title: 'Quote changed or differs',
      detail: 'This receipt covers a different quote document. Run a new review against the quote you have.', receipt };
  }
  if (receipt.freshness === 'historical') {
    return { code: 'historical', title: 'Historical receipt',
      detail: 'The quote matches this receipt. It was already marked historical at export.', receipt };
  }
  if (receipt.decision !== 'ready') {
    return { code: 'open', title: 'Quote matches · review still open',
      detail: 'The underlying decision still records a hold or an open review.', receipt };
  }
  return { code: 'matched', title: 'Quote matches this review',
    detail: 'This quote matches the ready-for-review receipt. Verify the current order and buyer evidence in the original case before proceeding.', receipt };
}
