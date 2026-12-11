import { assessConfirmation } from './confirmation.js';

export const SCHEMA = 2;
export const POLICY = 'relay-policy/3.0';
export const MODEL = 'relay-semantic/2.0';
const MAX_HISTORY = 20;
const MAX_EVENTS = 48;
const types = ['quote', 'order', 'notes'];

export async function fingerprint(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function document(kind, text, csv = '', pdfLines = []) {
  if (!types.includes(kind) || typeof text !== 'string' || typeof csv !== 'string' ||
      text.length > 6000 || csv.length > 6000) throw new Error('Document fields are limited to 6,000 characters.');
  if (!Array.isArray(pdfLines) || (pdfLines.length &&
      (pdfLines.length !== text.split(/\r?\n/).length ||
        pdfLines.some(row => !Number.isInteger(row.page) || row.page < 1 || !Number.isInteger(row.line) || row.line < 1)))) {
    throw new Error('PDF source locations no longer match the extracted text. Re-import the PDF.');
  }
  const parts = [kind, text, csv];
  if (pdfLines.length) parts.push(pdfLines);
  return { kind, text, csv, pdfLines, version: await fingerprint(parts) };
}

function event(state, type, description) {
  return [...state.events, { type, description, at: new Date().toISOString() }].slice(-MAX_EVENTS);
}

export function createCase(id, name) {
  return { id, name, schema: SCHEMA, seq: 0, docs: {}, documents: {}, quoteVersions: [],
    events: [], decisions: [], resolutions: [], pending: null, current: null, error: null };
}

export function setDocuments(state, docs, description) {
  if (types.every(kind => state.docs[kind]?.version === docs[kind]?.version)) return state;
  const version = docs.quote;
  const newQuote = version && !state.quoteVersions.some(doc => doc.version === version.version);
  if (newQuote && state.quoteVersions.length >= MAX_HISTORY) {
    throw new Error('This case has 20 quote versions. Export any needed history before resetting the case.');
  }
  const quoteVersions = newQuote ? [...state.quoteVersions, version] : state.quoteVersions;
  const retained = new Set([...state.decisions.flatMap(run => Object.values(run.versions)),
    ...quoteVersions.map(doc => doc.version)]);
  const documents = Object.fromEntries(Object.entries(state.documents ?? {}).filter(([key]) => retained.has(key)));
  for (const doc of Object.values(docs)) documents[doc.version] = doc;
  return {
    ...state, docs, documents, quoteVersions, seq: state.seq + 1, current: null, pending: null,
    resolutions: [], error: null,
    events: event(state, state.current || state.pending ? 'superseded' : 'documents', description)
  };
}

export function refreshPolicy(state) {
  const latest = state.current ?? state.pending;
  if (!latest || (latest.policy === POLICY && latest.model === MODEL)) return state;
  return { ...state, current: null, pending: null, resolutions: [], error: null, seq: state.seq + 1,
    events: event(state, 'superseded', 'Policy or model changed. Run a new review.') };
}

export function addResolution(state, findingId, text) {
  const finding = state.current?.findings.find(f => f.id === findingId && f.level === 'review' && !f.resolved);
  if (state.current?.key && finding?.requirement && assessConfirmation(finding.requirement, text).accepted &&
      !state.resolutions.some(item => item.findingId === findingId)) {
    return { ...state, current: null, pending: null, seq: state.seq + 1, error: null,
      resolutions: [...state.resolutions, { findingId, text: text.trim(), authority: 'reviewer-asserted' }],
      events: event(state, 'confirmation', 'Reviewer recorded evidence for one buyer condition.') };
  }
  return state;
}

export async function runKey(state) {
  return fingerprint([types.map(kind => state.docs[kind]?.version ?? null),
    state.quoteVersions.map(doc => doc.version).sort(), state.resolutions, POLICY, MODEL]);
}

export function begin(state, key, token) {
  if (state.pending?.key === key || state.current?.key === key) return state;
  const matching = state.decisions.find(result => result.key === key);
  if (matching) {
    return { ...state, current: matching, error: null, seq: state.seq + 1,
      events: event(state, 'replay', 'Restored the result for the same inputs and policy versions.') };
  }
  const retry = state.error?.key === key ? state.error.retry + 1 : 0;
  return { ...state, pending: { key, token, retry, started: Date.now(), policy: POLICY, model: MODEL },
    error: null, seq: state.seq + 1,
    events: event(state, 'run', retry ? 'Review retry started.' : 'Review started.') };
}

export function complete(state, token, key, result) {
  if (state.pending?.token !== token || state.pending.key !== key ||
      result.model !== MODEL || result.policy !== POLICY ||
      types.some(kind => result.versions[kind] !== state.docs[kind]?.version)) return state;
  const record = { ...result, key, retry: state.pending.retry, at: new Date().toISOString() };
  return { ...state, current: record, pending: null, error: null, seq: state.seq + 1,
    decisions: [record, ...state.decisions.filter(item => item.key !== key)].slice(0, MAX_HISTORY),
    events: event(state, 'decision', record.statusTitle) };
}

export function fail(state, token, reason, trace = []) {
  if (state.pending?.token !== token) return state;
  return { ...state, error: { ...state.pending, reason, trace }, pending: null, seq: state.seq + 1,
    events: event(state, 'interruption', reason) };
}

export function report(result, includeEvidence = false) {
  const metadata = { schema: SCHEMA, key: result.key, decision: result.decision, reviewedAt: result.at,
    model: result.model, policy: result.policy, documentFingerprints: result.versions,
    findings: result.findings.map(finding => ({ code: finding.code, level: finding.level,
      resolved: Boolean(finding.resolved),
      evidence: finding.evidence.map(source => ({ document: source.document,
        version: source.version, location: source.location })) })) };
  return includeEvidence ? { ...metadata, review: result } : metadata;
}
