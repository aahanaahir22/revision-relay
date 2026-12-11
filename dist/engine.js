import { classifyClause, clauses } from './semantic.js';
import { MODEL, POLICY } from './case-state.js';
import { assessConfirmation, confirmationRequirement } from './confirmation.js';

export const MAX_INPUT = 6000;
const labels = {
  'approved quote': 'id', 'purchase order': 'id', 'quote reference': 'reference',
  'quote number': 'quote-id', 'po number': 'order-id', 'quote no': 'quote-id',
  'quote ref': 'reference', 'quote revision': 'revision',
  revision: 'revision', currency: 'currency', delivery: 'delivery', 'delivery date': 'delivery'
};
const identifier = /^[A-Za-z0-9][A-Za-z0-9-]{0,31}$/;
const money = /^\d{1,5}\.\d{2}$/;
const units = new Set(['EA', 'CASE', 'BOX', 'PACK', 'PALLET']);
const names = { quote: 'Quote', order: 'Purchase order', notes: 'Buyer notes' };
const edition = { revision: 'quote revision', currency: 'currency', delivery: 'delivery date' };
const fieldsFor = kind => kind === 'quote' ? ['id', 'revision', 'currency', 'delivery']
  : ['id', 'reference', 'revision', 'currency', 'delivery'];

function validField(key, value) {
  if (key === 'revision') return /^[1-9]\d{0,5}$/.test(value);
  if (key === 'currency') return ['USD', 'EUR', 'GBP', 'INR', 'CAD', 'AUD'].includes(value);
  if (key === 'delivery') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(value + 'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
  }
  return identifier.test(value);
}

const issue = (level, code, title, evidence = [], action = title) =>
  ({ level, code, id: code, title, evidence, action });
const evidence = (kind, version, line, text, format = 'text') => ({
  document: names[kind], kind, version, line, text, format,
  location: (format === 'csv' ? 'Row ' : 'Line ') + line
});

function csvFields(line) {
  if (!/^(?:"(?:[^"]|"")*"|[^",]*)(,(?:"(?:[^"]|"")*"|[^",]*))*$/.test(line)) return null;
  const quotedOrBare = /("(?:[^"]|"")*"|[^,]*)(,|$)/g;
  const result = [];
  for (const match of line.matchAll(quotedOrBare)) {
    if (!match[0] && match.index === line.length && !line.endsWith(',')) break;
    const raw = match[1];
    result.push((raw.startsWith('"') ? raw.slice(1, -1).replaceAll('""', '"') : raw).trim());
  }
  return result;
}

export function extract(kind, text, csv = '', version = kind, pdfLines = []) {
  const fields = {};
  const items = new Map();
  const issues = [];
  const doc = names[kind];
  const invalid = (code, title, source) => issues.push(issue('review', code, title, source ? [source] : []));

  function ingestItem(parts, source) {
    const [rawSku, quantity, rawUnit, price] = parts.length === 3 ?
      [parts[0], parts[1], 'EA', parts[2]] : parts;
    if (![3, 4].includes(parts.length) || !identifier.test(rawSku ?? '') ||
        !/^[1-9]\d{0,5}$/.test(quantity ?? '') || !money.test(price ?? '') ||
        !units.has(rawUnit?.toUpperCase())) {
      invalid('invalid-item', 'Check SKU, quantity, supported unit and unit price', source);
      return;
    }
    const sku = rawSku.toUpperCase();
    if (items.has(sku)) {
      issues.push(issue('review', 'duplicate-item', 'Duplicate item ' + sku, [items.get(sku).evidence, source]));
      return;
    }
    items.set(sku, { quantity: Number(quantity), unit: rawUnit.toUpperCase(),
      cents: Number(price.replace('.', '')), evidence: source });
  }

  let itemTable = false;
  for (const [offset, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line) continue;
    const source = evidence(kind, version, offset + 1, raw);
    if (pdfLines[offset]) {
      source.format = 'pdf';
      source.location = 'Page ' + pdfLines[offset].page + ', line ' + pdfLines[offset].line;
    }
    if (/^sku\s+(?:quantity|qty)\s+(?:unit|uom)\s+unit price$/i.test(line)) {
      itemTable = true;
      continue;
    }
    if (itemTable && !line.includes(':')) {
      ingestItem(line.split(/\s+/), source);
      continue;
    }
    const match = /^([^:]+):\s*(.*)$/.exec(line);
    if (!match) {
      invalid('unknown-line', 'Review unrecognized document line', source);
      continue;
    }
    const label = match[1].trim().toLowerCase();
    const value = match[2].trim();
    if (label === 'item') {
      ingestItem(value.split('|').map(part => part.trim()), source);
      continue;
    }
    const alias = Object.hasOwn(labels, label) ? labels[label] : null;
    const key = (alias === 'quote-id' && kind === 'quote') || (alias === 'order-id' && kind === 'order') ? 'id' : alias;
    const expected = alias !== 'id' || label === (kind === 'quote' ? 'approved quote' : 'purchase order');
    if (!key || !fieldsFor(kind).includes(key) || !expected) {
      invalid('unsupported-field', 'Review unsupported field: ' + label, source);
    } else if (!validField(key, value)) {
      invalid('invalid-field', 'Invalid ' + label, source);
    } else if (fields[key]) {
      issues.push(issue('review', 'duplicate-field', 'Duplicate ' + label, [fields[key].evidence, source]));
    } else {
      fields[key] = { value, evidence: source };
    }
  }

  if (csv.trim()) {
    const rows = csv.split(/\r?\n/);
    if (csvFields(rows[0].replace(/^\uFEFF/, ''))?.join(',').toLowerCase() !== 'sku,quantity,unit,unit_price') {
      invalid('csv-header', 'Use the CSV template header', evidence(kind, version, 1, rows[0], 'csv'));
    } else {
      for (const [index, row] of rows.slice(1).entries()) {
        if (!row.trim()) continue;
        const source = evidence(kind, version, index + 2, row, 'csv');
        const parts = csvFields(row);
        if (parts?.length === 4) ingestItem(parts, source);
        else invalid('csv-row', 'Review malformed CSV row', source);
      }
    }
  }

  for (const key of fieldsFor(kind)) {
    if (!fields[key]) invalid('missing-field', doc + ' is missing a valid ' + key);
  }
  if (!items.size) invalid('missing-items', doc + ' has no valid line items');
  if (items.size > 50) invalid('item-limit', doc + ' exceeds 50 line items');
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
    if (a.value !== b.value) {
      result.push(issue('hold', 'field-' + right, title, [a.evidence, b.evidence],
        'Update the PO ' + (edition[right] ?? 'quote reference') + ' to ' + a.value + '.'));
    }
  }
  for (const sku of new Set([...quote.items.keys(), ...order.items.keys()])) {
    const a = quote.items.get(sku);
    const b = order.items.get(sku);
    if (!a || !b) {
      result.push({ ...issue('hold', 'line-membership', sku + (a ? ' missing from PO' : ' appears only in the PO'),
        [(a ?? b).evidence], a ? 'Add the approved ' + sku + ' line.' : 'Remove unapproved item ' + sku + '.'), id: sku + '-membership' });
      continue;
    }
    const comparables = [
      ['quantity', 'quantity', a.quantity],
      ['unit', 'unit', a.unit],
      ['cents', 'unit price', (a.cents / 100).toFixed(2)]
    ];
    for (const [key, label, value] of comparables) {
      if (a[key] !== b[key]) {
        result.push({ ...issue('hold', 'line-' + key, sku + ' ' + label + ' changed',
          [a.evidence, b.evidence], 'Set ' + sku + ' ' + label + ' to ' + value + '.'), id: sku + '-' + key });
      }
    }
  }
  return result;
}

function reviewNotes(text, version, resolutions, scope) {
  return clauses(text).flatMap(segment => {
    const model = classifyClause(segment.span);
    if (model.label === 'routine') return [];
    const id = 'note-' + segment.line + '-' + segment.column;
    const requirement = confirmationRequirement(segment, model.label, scope);
    const resolution = requirement && resolutions.find(item => item.findingId === id &&
      item.authority === 'reviewer-asserted' && assessConfirmation(requirement, item.text).accepted);
    const title = requirement?.title ?? (model.label === 'uncertain' ? 'Unclear buyer instruction'
      : 'Buyer note needs ' + model.label + ' review');
    const source = { ...evidence('notes', version, segment.line, segment.raw),
      span: segment.span, column: segment.column, location: 'Line ' + segment.line + ', column ' + segment.column };
    return [{ ...issue('review', 'buyer-' + model.label, title, [source],
      requirement?.action ?? 'Resolve this instruction with the buyer or reviewer.'),
      id, model, intent: segment.intent, negated: segment.negated,
      requirement, confirmable: Boolean(requirement), resolved: Boolean(resolution), resolution }];
  });
}

function total(doc) {
  if (doc.issues.length) return null;
  return { currency: doc.fields.currency.value, cents: [...doc.items.values()]
    .reduce((sum, item) => sum + item.cents * item.quantity, 0) };
}

function correction(quote, order) {
  return [
    'Purchase order: ' + order.fields.id.value,
    'Quote reference: ' + quote.fields.id.value,
    'Revision: ' + quote.fields.revision.value,
    'Currency: ' + quote.fields.currency.value,
    'Delivery: ' + quote.fields.delivery.value,
    ...[...quote.items].map(([sku, item]) => 'Item: ' +
      [sku, item.quantity, item.unit, (item.cents / 100).toFixed(2)].join(' | '))
  ].join('\n');
}

export function audit({ quote, order, notes = '', quoteCsv = '', orderCsv = '', quotePdf = [], orderPdf = [] }, options = {}) {
  if ([quote, order, notes, quoteCsv, orderCsv].some(x => typeof x !== 'string' || x.length > MAX_INPUT)) {
    throw new Error('Each document field must be text with at most 6,000 characters.');
  }
  if (!quote.trim() || !order.trim()) throw new Error('Add both the approved quote and purchase order.');
  const { versions = { quote: 'quote', order: 'order', notes: 'notes' }, resolutions = [] } = options;
  const started = performance.now();
  const trace = [];
  function step(name, input, detail, fn, status = 'ran') {
    const before = performance.now();
    const result = fn();
    const entry = { name, input, detail: detail(result), elapsedMs: performance.now() - before, status };
    trace.push(entry);
    options.onStep?.(entry);
    return result;
  }
  step('Intake & revision', 'Document fingerprints', () => options.ambiguousQuote
    ? 'Two conflicting copies share the same quote number and revision.'
    : options.newerQuote ? 'A newer approved revision is recorded in this case.'
      : 'Operator selected the approved quote.', () => versions);
  const a = step('Quote reader', 'Approved quote', value => value.items.size + ' item(s) extracted',
    () => extract('quote', quote, quoteCsv, versions.quote, quotePdf));
  const b = step('Order reader', 'Buyer purchase order', value => value.items.size + ' item(s) extracted',
    () => extract('order', order, orderCsv, versions.order, orderPdf));
  const invalid = [...a.issues, ...b.issues];
  if (options.ambiguousQuote) invalid.push(issue('review', 'ambiguous-revision',
    'Conflicting copies of the same quote revision', [options.ambiguousQuote, a.fields.revision.evidence],
    'Register a uniquely numbered approved quote revision.'));
  if (options.newerQuote) invalid.push(issue('review', 'newer-revision',
    'A newer approved quote already exists', [a.fields.revision.evidence, options.newerQuote],
    'Use the newest approved quote recorded for this order.'));
  const scope = { quoteId: a.fields.id?.value, orderId: b.fields.id?.value,
    revision: a.fields.revision?.value, date: a.fields.delivery?.value };
  const note = step('Buyer-note reviewer', MODEL,
    rows => rows.length + ' instruction(s) · ' + rows.filter(row => row.model.label === 'uncertain').length + ' abstention(s)' +
      (rows.length ? ' · ' + [...new Set(rows.map(row => row.model.route))].join(', ') : ''),
    () => reviewNotes(notes, versions.notes, resolutions, scope));
  const differences = step('Reconciliation', 'Exact fields and line items', rows => rows.length + ' mismatch(es)',
    () => invalid.length ? [] : reconcile(a, b), invalid.length ? 'skipped' : 'ran');
  const findings = [...differences, ...invalid, ...note].map((finding, i) =>
    finding.level === 'review' && !finding.confirmable ? { ...finding, id: finding.id + '-' + i } : finding);
  const planned = step('Correction planner', 'Unresolved findings', value => value.length + ' action(s)',
    () => findings.filter(finding => !finding.resolved).map(f => ({
      id: f.id, type: f.level === 'hold' ? 'change-po' : f.confirmable ? 'confirmation' : 'correct-input',
      action: f.action, evidence: f.evidence
    })));
  const decision = step('Decision policy', POLICY, status => status,
    () => differences.length ? 'hold' : findings.some(f => !f.resolved) ? 'review' : 'ready');
  const remainingNotes = note.filter(finding => !finding.resolved);
  const statusTitle = decision === 'hold' ? 'Hold for correction'
    : decision === 'ready' ? 'Ready for team review' : invalid.length ? 'Check document details'
    : remainingNotes.length === 1 && remainingNotes[0].requirement ? remainingNotes[0].requirement.title
    : 'Review buyer instructions';
  return {
    decision, statusTitle, findings, planned, trace, versions, policy: POLICY, model: MODEL,
    quoteRevision: a.fields.revision?.value ?? null, quoteId: a.fields.id?.value ?? null,
    orderId: b.fields.id?.value ?? null, correctedOrder: differences.length ? correction(a, b) : null,
    approvedTotal: total(a), orderTotal: total(b), comparisonSkipped: invalid.length > 0,
    elapsedMs: performance.now() - started
  };
}

export function auditCase(state, options = {}) {
  const { quote, order, notes } = state.docs;
  const active = quote ? extract('quote', quote.text, quote.csv, quote.version, quote.pdfLines) : null;
  const canonical = parsed => JSON.stringify([
    Object.fromEntries(fieldsFor('quote').map(key => [key, parsed.fields[key]?.value])),
    [...parsed.items].map(([sku, item]) => [sku, item.quantity, item.unit, item.cents])
      .sort((a, b) => a[0].localeCompare(b[0], 'en'))
  ]);
  const historical = active && !active.issues.length ? (state.quoteVersions ?? [])
    .filter(doc => doc.version !== quote.version)
    .map(doc => extract('quote', doc.text, doc.csv, doc.version, doc.pdfLines))
    .filter(prior => !prior.issues.length && prior.fields.id.value === active.fields.id.value) : [];
  const ambiguous = historical.find(prior => prior.fields.revision.value === active.fields.revision.value &&
    canonical(prior) !== canonical(active));
  const newer = historical.filter(prior => Number(prior.fields.revision.value) > Number(active.fields.revision.value))
    .sort((a, b) => Number(b.fields.revision.value) - Number(a.fields.revision.value))[0];
  return audit({ quote: quote?.text, order: order?.text, notes: notes?.text ?? '',
    quoteCsv: quote?.csv, orderCsv: order?.csv, quotePdf: quote?.pdfLines, orderPdf: order?.pdfLines }, {
    ...options, versions: { quote: quote?.version, order: order?.version, notes: notes?.version },
    resolutions: state.resolutions, ambiguousQuote: ambiguous?.fields.revision.evidence,
    newerQuote: newer?.fields.revision.evidence
  });
}
