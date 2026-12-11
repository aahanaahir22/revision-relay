import { classify } from './model.js';

export const MAX_INPUT = 6000;
const labels = {
  'approved quote': 'id', 'purchase order': 'id', 'quote reference': 'reference',
  revision: 'revision', currency: 'currency', delivery: 'delivery'
};
const identifier = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
// Together with the item and quantity limits, this keeps the sum in safe integer cents.
const money = /^\d{1,5}\.\d{2}$/;
const dateFormat = /^\d{4}-\d{2}-\d{2}$/;

function validDate(value) {
  if (!dateFormat.test(value)) return false;
  const asDate = new Date(value + 'T00:00:00Z');
  return Number.isFinite(asDate.valueOf()) && asDate.toISOString().slice(0, 10) === value;
}
function requiredFields(kind) {
  return kind === 'quote' ? ['id', 'revision', 'currency', 'delivery']
    : ['id', 'reference', 'revision', 'currency', 'delivery'];
}
function validField(key, value) {
  if (key === 'revision') return /^[1-9]\d{0,5}$/.test(value);
  if (key === 'currency') return /^[A-Z]{3}$/.test(value);
  if (key === 'delivery') return validDate(value);
  return identifier.test(value);
}
function issue(level, title, evidence = []) {
  return { level, title, evidence };
}

export function extract(kind, text) {
  const fields = {};
  const items = new Map();
  const issues = [];
  const document = kind === 'quote' ? 'Quote' : 'Purchase order';
  for (const [offset, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const evidence = { document, line: offset + 1, text: line };
    const found = /^([^:]+):\s*(.*)$/.exec(line);
    if (!found) {
      issues.push(issue('review', 'Unrecognized document line', [evidence]));
      continue;
    }
    const [, rawLabel, value] = found;
    const label = rawLabel.trim().toLowerCase();
    if (label === 'item') {
      const parts = value.split('|').map(part => part.trim());
      const [sku, quantity, unitPrice] = parts;
      if (parts.length !== 3 || !identifier.test(sku) ||
          !/^[1-9]\d{0,5}$/.test(quantity) || !money.test(unitPrice)) {
        issues.push(issue('review', 'Item needs SKU, quantity and unit price up to 99,999.99', [evidence]));
        continue;
      }
      if (items.has(sku)) {
        issues.push(issue('review', 'Duplicate item ' + sku, [items.get(sku).evidence, evidence]));
        continue;
      }
      items.set(sku, {
        quantity: Number(quantity),
        cents: Number(unitPrice.replace('.', '')),
        evidence
      });
      continue;
    }
    const key = Object.hasOwn(labels, label) ? labels[label] : null;
    if (!key || !requiredFields(kind).includes(key) ||
        (key === 'id' && label !== (kind === 'quote' ? 'approved quote' : 'purchase order'))) {
      issues.push(issue('review', 'Unexpected field in ' + document.toLowerCase(), [evidence]));
    } else if (!validField(key, value)) {
      issues.push(issue('review', 'Invalid ' + label, [evidence]));
    } else if (fields[key]) {
      issues.push(issue('review', 'Duplicate ' + label, [fields[key].evidence, evidence]));
    } else {
      fields[key] = { value, evidence };
    }
  }
  for (const key of requiredFields(kind)) {
    if (!fields[key]) issues.push(issue('review', document + ' is missing a valid ' + key));
  }
  if (!items.size) issues.push(issue('review', document + ' has no valid line items'));
  if (items.size > 50) issues.push(issue('review', document + ' exceeds 50 line items'));
  return { fields, items, issues };
}

function reconcile(quote, order) {
  const result = [];
  const comparisons = [
    ['id', 'reference', 'PO references a different quote'],
    ['revision', 'revision', 'PO uses a different quote revision'],
    ['currency', 'currency', 'Currency changed'],
    ['delivery', 'delivery', 'Delivery date changed']
  ];
  for (const [left, right, title] of comparisons) {
    const a = quote.fields[left];
    const b = order.fields[right];
    if (a && b && a.value !== b.value) result.push(issue('hold', title, [a.evidence, b.evidence]));
  }
  for (const sku of new Set([...quote.items.keys(), ...order.items.keys()])) {
    const a = quote.items.get(sku);
    const b = order.items.get(sku);
    if (!a || !b) {
      result.push(issue('hold', sku + (a ? ' missing from PO' : ' appears only in the PO'),
        [(a ?? b).evidence]));
    } else {
      if (a.quantity !== b.quantity) result.push(issue('hold', sku + ' quantity changed', [a.evidence, b.evidence]));
      if (a.cents !== b.cents) result.push(issue('hold', sku + ' unit price changed', [a.evidence, b.evidence]));
    }
  }
  return result;
}

function reviewNotes(text) {
  const findings = [];
  for (const [offset, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const evidence = { document: 'Buyer notes', line: offset + 1, text: line };
    const prediction = classify(line);
    if (prediction.label === 'routine') continue;
    const title = prediction.label === 'uncertain' ? 'Unclear buyer instruction'
      : 'Buyer note needs ' + prediction.label + ' review';
    findings.push({ ...issue('review', title, [evidence]), model: prediction });
  }
  return findings;
}

function totals(extracted) {
  if (extracted.issues.length) return null;
  return {
    currency: extracted.fields.currency.value,
    cents: [...extracted.items.values()].reduce((sum, item) => sum + item.cents * item.quantity, 0)
  };
}

export function audit({ quote, order, notes = '' }) {
  const values = [quote, order, notes];
  if (values.some(value => typeof value !== 'string' || value.length > MAX_INPUT)) {
    throw new Error('Each document must be text with at most 6,000 characters.');
  }
  if (!quote.trim() || !order.trim()) throw new Error('Add both the approved quote and purchase order.');
  const start = performance.now();
  const trace = [];
  const step = (name, detail, compute) => {
    const before = performance.now();
    const output = compute();
    trace.push({ name, detail: detail(output), elapsedMs: performance.now() - before });
    return output;
  };

  const parsedQuote = step('Quote reader', doc => doc.items.size + ' item(s) extracted', () => extract('quote', quote));
  const parsedOrder = step('Order reader', doc => doc.items.size + ' item(s) extracted', () => extract('order', order));
  const docFindings = [...parsedQuote.issues, ...parsedOrder.issues];
  const noteFindings = step('Buyer-note reviewer', matches => matches.length + ' note(s) routed to review',
    () => reviewNotes(notes));
  const differences = step('Reconciliation', matches => matches.length + ' mismatch(es)',
    () => docFindings.length ? [] : reconcile(parsedQuote, parsedOrder));
  const findings = [...differences, ...docFindings, ...noteFindings];
  const decision = step('Decision policy', status => status, () =>
    differences.length ? 'hold' : findings.length ? 'review' : 'ready');
  return {
    id: globalThis.crypto?.randomUUID?.() ?? 'audit-' + Date.now(),
    createdAt: new Date().toISOString(),
    decision,
    findings,
    trace,
    elapsedMs: performance.now() - start,
    quoteId: parsedQuote.fields.id?.value ?? null,
    orderId: parsedOrder.fields.id?.value ?? null,
    approvedTotal: totals(parsedQuote),
    orderTotal: totals(parsedOrder),
    comparisonSkipped: docFindings.length > 0
  };
}
