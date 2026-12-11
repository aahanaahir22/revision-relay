import { cases, correctedOrder, updatedQuote, sampleConfirmation, staleConfirmation } from './cases.js';
import { document as versionDocument, setDocuments, addResolution, runKey, begin, complete, fail, refreshPolicy } from './case-state.js';
import { assessConfirmation } from './confirmation.js';
import { createReceipt } from './receipt.js';
import { openStore } from './store.js';

const el = id => document.getElementById(id);
const create = (name, text, className) => {
  const node = document.createElement(name);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const labels = {
  hold: ['Hold for correction', 'The order differs from the approved quote.'],
  review: ['Review buyer instructions', 'Resolve the open evidence or correct the input before proceeding.'],
  ready: ['Ready for team review', 'The current documents and the recorded review evidence support the handoff.']
};
const select = el('scenario');
const store = await openStore();
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('revision-relay-live') : null;
let owner = crypto.randomUUID();
try {
  owner = sessionStorage.getItem('revision-relay-tab') ?? owner;
  sessionStorage.setItem('revision-relay-tab', owner);
} catch { /* A failed session store falls back to stale-run recovery. */ }
const formFields = { quote: ['quote', 'quote-csv'], order: ['order', 'order-csv'], notes: ['notes'] };
const custom = { id: 'custom', name: 'Review my documents', detail: 'Paste text or attach line-item CSV for a local review.' };
const scenarios = [...cases, custom];
let state;
let dirty = false;
let viewed = null;
let activeWorker;
let operating = false;
let switching = false;
let checkFeedback = null;
const pdfMaps = { quote: [], order: [] };

function showError(message) {
  el('run-error').textContent = message;
  el('run-error').hidden = !message;
}

function button(id, lock, fn) {
  el(id).addEventListener('click', event => {
    event.preventDefault();
    execute(fn, lock);
  });
}

async function execute(fn, lock = true) {
  if (lock && operating) return;
  if (lock) operating = true;
  showError('');
  renderLocks();
  try { await fn(); }
  catch (error) { showError(error.message || 'The action failed. Try again.'); }
  finally { if (lock) operating = false; renderLocks(); }
}

function currentSample() {
  return scenarios.find(sample => sample.id === state?.id);
}

function fillForm() {
  for (const [kind, [text, csv]] of Object.entries(formFields)) {
    el(text).value = state.docs[kind]?.text ?? '';
    if (csv) el(csv).value = state.docs[kind]?.csv ?? '';
  }
  for (const kind of ['quote', 'order']) pdfMaps[kind] = state.docs[kind]?.pdfLines ?? [];
  describePdf();
  dirty = false;
}

async function collectDocuments(fields) {
  return Object.fromEntries(await Promise.all(Object.keys(formFields).map(async kind => [
    kind, await versionDocument(kind, fields[kind] ?? '', fields[kind + 'Csv'] ?? '', fields[kind + 'Pdf'] ?? [])
  ])));
}

async function update(reducer, { notify = true } = {}) {
  const id = state.id;
  const next = await store.update(id, state.name, reducer);
  if (state.id === id) {
    state = next;
    if (notify) channel?.postMessage({ id, seq: next.seq });
    render();
  }
  return next;
}

channel?.addEventListener('message', async ({ data }) => {
  if (data.id !== state?.id || data.seq <= state.seq) return;
  const next = await store.update(state.id, state.name);
  if (next.id === state.id && next.seq > state.seq) {
    state = next;
    if (!dirty) fillForm();
    render();
  }
});

async function openCase(sample, reset = false) {
  switching = true;
  if (reset) await store.clear(sample.id);
  let restored = await store.update(sample.id, sample.name, refreshPolicy);
  if (!Object.keys(restored.docs).length && sample.id !== 'custom') {
    const docs = await collectDocuments(sample);
    restored = await store.update(sample.id, sample.name, prior => setDocuments(prior, docs, 'Loaded synthetic case documents.'));
  }
  // A disconnected tab cannot return a worker response. An older in-flight run is recoverable.
  const isReload = performance.getEntriesByType('navigation')[0]?.type === 'reload';
  if (restored.pending && (Date.now() - restored.pending.started > 6500 ||
      (isReload && restored.pending.token.startsWith(owner + '/')))) {
    restored = await store.update(sample.id, sample.name, prior => fail(prior, restored.pending.token,
      'The previous review was interrupted. Retry with the saved inputs.'));
  }
  state = restored;
  viewed = null;
  checkFeedback = null;
  fillForm();
  select.value = sample.id;
  el('scenario-description').textContent = sample.detail;
  el('evidence-details').open = false;
  el('evidence-view').textContent = 'Choose a source link from a finding.';
  switching = false;
  render();
}

function amounts(total) {
  return total ? total.currency + ' ' + new Intl.NumberFormat('en-US', {
    minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(total.cents / 100) : 'Unavailable';
}

function jumpToEvidence(source) {
  const selected = state.documents?.[source.version];
  const content = selected && (source.format === 'csv' ? selected.csv : selected.text);
  const lines = content?.split(/\r?\n/) ?? [];
  const view = el('evidence-view');
  view.replaceChildren(create('strong', source.document + ' · ' + source.location + ' · ' + String(source.version).slice(0, 8)),
    document.createTextNode('\n'));
  if (lines.length) {
    for (let index = Math.max(0, source.line - 3); index < Math.min(lines.length, source.line + 2); index++) {
      const row = (index + 1) + '  ' + lines[index] + '\n';
      view.append(index + 1 === source.line ? create('mark', row) : document.createTextNode(row));
    }
  } else view.append(create('mark', source.text));
  el('evidence-details').open = true;
  el('evidence-details').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderFinding(finding, isCurrent) {
  const item = create('article', undefined, 'finding');
  item.append(create('h3', finding.title + (finding.resolved ? ' · Resolved' : '')));
  item.append(create('p', finding.resolved ? 'Reviewer-asserted evidence: ' + finding.resolution.text : finding.action,
    finding.resolved ? 'resolved' : undefined));
  if (finding.model) {
    const wording = { request: 'Buyer request', condition: 'Buyer condition', confirmation: 'Buyer confirmation' };
    item.append(create('p', [wording[finding.intent], finding.negated ? 'Negative instruction' : '']
      .filter(Boolean).join(' · '), 'unranked'));
  }
  for (const source of finding.evidence) {
    const button = create('button', source.document + ' · ' + source.location + ' · ' + source.version.slice(0, 8) +
      '\n' + (source.span ?? source.text), 'subtle-button source-button');
    button.type = 'button';
    button.addEventListener('click', () => jumpToEvidence(source));
    item.append(button);
  }
  if (finding.confirmable && !finding.resolved && isCurrent && state.id === 'custom') {
    const form = create('form', undefined, 'form-end actions');
    const label = create('label', 'Confirmation from the buyer');
    const input = create('textarea');
    input.id = 'confirmation-' + finding.id;
    label.htmlFor = input.id;
    input.required = true;
    input.maxLength = 1000;
    input.rows = 3;
    const scope = finding.requirement;
    input.placeholder = 'Include ' + scope.orderId + ', ' + scope.quoteId + ', revision ' +
      scope.revision + (scope.date ? ' and delivery date ' + scope.date : '') + '.';
    const action = create('button', 'Check and record confirmation', 'subtle-button');
    action.type = 'submit';
    form.className = 'confirmation-form field';
    form.append(label, input, action);
    form.addEventListener('submit', event => {
      event.preventDefault();
      execute(() => recordConfirmation(finding.id, input.value));
    });
    item.append(form);
  }
  return item;
}

function renderConfirmationFeedback(showing, isCurrent) {
  const panel = el('confirmation-checks');
  const feedback = isCurrent && checkFeedback?.key === showing.key ? checkFeedback : null;
  panel.hidden = !feedback;
  if (!feedback) return;
  panel.replaceChildren(create('strong', 'Reply did not clear this condition'),
    create('p', 'The case is still open. Check the failed items below.'));
  const list = create('ul');
  for (const check of feedback.checks) {
    list.append(create('li', (check.pass ? 'Matched · ' : 'Needs attention · ') + check.label));
  }
  panel.append(list);
}

function renderTrace(trace, timing, retries) {
  el('trace').hidden = !trace.length;
  el('trace-time').textContent = timing == null ? '' : timing.toFixed(2) + ' ms · ' + retries + ' retries';
  el('steps').replaceChildren(...trace.map(step => {
    const item = create('li', step.name + ' · ' + (step.status ?? 'ran'));
    item.append(create('span', [step.input, step.detail,
      Number.isFinite(step.elapsedMs) ? step.elapsedMs.toFixed(2) + ' ms' : ''].filter(Boolean).join(' · ')));
    return item;
  }));
}

function render() {
  if (!state) return;
  const sample = currentSample();
  const isGuided = state.id === 'same-total';
  const showing = viewed ?? (!dirty ? state.current : null);
  const isCurrent = Boolean(showing && showing.key === state.current?.key && !dirty);
  const next = state.docs.quote?.text.match(/^Revision:\s*(\d+)\s*$/m)?.[1];
  const stale = !state.current && state.decisions.length;
  const hasRev4 = state.decisions.some(result => result.quoteRevision === '4' && result.decision === 'ready');
  const stage = next === '5' ? 4 : hasRev4 ? 3 : state.decisions.some(d => d.decision === 'review') ? 3 :
    state.decisions.length ? 2 : 1;
  el('guide-title').textContent = sample.name;
  el('guide-detail').textContent = state.id === 'custom'
    ? 'Custom documents stay in this browser. Quote approval is asserted by the reviewer.' : 'Synthetic sample documents';
  el('guided-steps').hidden = !isGuided;
  el('guided-steps').replaceChildren(...['Find the mismatch', 'Preview a correction', 'Verify evidence', 'Reopen on revision 5'].map((name, index) => {
    const item = create('li', name);
    if (index + 1 === stage) item.setAttribute('aria-current', 'step');
    return item;
  }));
  el('quote-edition').textContent = next ? 'Active quote r' + next : 'Working inputs';
  el('run-status').textContent = dirty ? 'Document edits are pending. Rerun the review to use them.'
    : state.pending ? 'Review in progress.' : state.error ? state.error.reason : state.current ? 'Current review saved.'
      : stale ? 'Previous review is stale. Review the current documents.' : '';
  el('drill').hidden = state.id !== 'recovery' || Boolean(state.current || state.error);
  el('run').textContent = state.error ? 'Retry order review →' : 'Run order review →';
  el('history-caption').textContent = store.persistent
    ? 'Reviews and source evidence stay in this browser. Prior decisions remain available when the case changes.'
    : 'Storage is unavailable. Reviews will be lost when this page closes.';
  const history = el('history');
  history.replaceChildren(...state.decisions.map(result => {
    const item = create('li');
    const link = create('button', 'r' + (result.quoteRevision ?? '?') + ' · ' + (result.statusTitle ?? labels[result.decision][0]) +
      (result.key === state.current?.key ? ' · Current' : ' · Historical'), 'subtle-button');
    link.type = 'button';
    link.addEventListener('click', () => {
      viewed = result;
      render();
      el('outcome-title').scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    item.append(link);
    return item;
  }));
  if (!state.decisions.length) history.append(create('li', 'No completed reviews.'));
  el('events').replaceChildren(...state.events.slice(-12).reverse().map(event => create('li', event.description)));
  el('result').hidden = !showing;
  el('empty').hidden = Boolean(showing);
  el('hypothetical').hidden = true;
  el('draft').hidden = true;
  el('raw-toggle').checked = false;
  if (!showing) {
    el('outcome-edition').textContent = stale ? 'Prior review stale' : '';
    el('empty').textContent = state.error ? 'This run did not complete. Use Retry order review.'
      : dirty ? 'Working copy changed. Run a new review to check the edited documents.'
      : 'Run a review for the active documents. Prior decisions are in the timeline.';
    renderTrace(state.error?.trace ?? [], null, 0);
    renderLocks();
    return;
  }
  const [title, description] = labels[showing.decision];
  el('outcome-edition').textContent = isCurrent ? 'Current' : 'Historical · superseded';
  const card = el('decision');
  card.className = 'decision ' + showing.decision;
  const waiting = {
    'Awaiting procurement sign-off': 'Record procurement’s sign-off for this purchase order and quote revision.',
    'Awaiting warehouse confirmation': 'Record the buyer’s receiving confirmation for this order and delivery date.',
    'Check document details': 'Correct the flagged inputs before comparing the order.'
  };
  card.replaceChildren(create('h3', showing.statusTitle ?? title),
    create('p', isCurrent ? waiting[showing.statusTitle] ?? description
      : 'Historical outcome. Check current evidence before using it.'));
  el('totals').replaceChildren(...[['Approved quote', showing.approvedTotal], ['Purchase order', showing.orderTotal]]
    .map(([title, total]) => {
      const cell = create('div', undefined, 'amount');
      cell.append(create('span', title), create('strong', amounts(total)));
      return cell;
    }));
  el('findings').replaceChildren(...showing.findings.map(finding => renderFinding(finding, isCurrent)));
  if (!showing.findings.length) el('findings').append(create('p', 'No open or recorded findings.', 'unranked'));
  el('preview').hidden = !(isCurrent && showing.correctedOrder);
  el('copy-draft').hidden = !(isCurrent && showing.planned.length);
  el('apply-po').hidden = !(isCurrent && isGuided && next === '4' && showing.correctedOrder);
  el('record-sample').hidden = !(isCurrent && isGuided && next === '4' && showing.decision === 'review' &&
    showing.findings.some(f => f.confirmable && f.intent === 'condition' && !f.resolved));
  el('test-stale-confirmation').hidden = el('record-sample').hidden;
  el('approve-next').hidden = !(isCurrent && isGuided && next === '4' && showing.decision === 'ready');
  renderTrace(showing.trace, showing.elapsedMs, showing.retry);
  renderConfirmationFeedback(showing, isCurrent);
  renderLocks();
}

function renderLocks() {
  const locked = operating || switching;
  el('run').disabled = locked;
  el('reset-case').disabled = locked;
  select.disabled = locked;
  for (const kind of ['quote', 'order']) {
    el(kind + '-pdf-file').disabled = locked;
    el(kind + '-csv-file').disabled = locked;
  }
  for (const id of ['preview', 'apply-po', 'record-sample', 'test-stale-confirmation', 'approve-next', 'drill']) el(id).disabled = locked;
}

async function performRun({ interrupt = false } = {}) {
  const snapshot = state;
  const key = await runKey(snapshot);
  const token = owner + '/' + crypto.randomUUID();
  const prepared = await update(prior => prior.seq === snapshot.seq ? begin(prior, key, token) : prior);
  if (prepared.pending?.token !== token) {
    if (prepared.current?.key === key) return;
    if (prepared.pending?.key === key && Date.now() - prepared.pending.started > 6500) {
      await update(prior => fail(prior, prepared.pending.token, 'Recovered an interrupted worker. Retrying.'));
      return performRun({ interrupt });
    }
    throw new Error('The case changed or a review is active in another tab. Refresh the case and retry.');
  }
  let worker;
  let timer;
  const progress = [];
  const result = await new Promise(resolve => {
    let ended = false;
    const finish = (outcome) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      worker?.terminate();
      if (activeWorker === worker) activeWorker = null;
      resolve(outcome);
    };
    try {
      worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      activeWorker = worker;
      worker.addEventListener('message', ({ data }) => {
        if (data.token !== token) return;
        if (data.type === 'checkpoint') {
          if (interrupt) {
            progress.push({ name: data.stage, status: 'interrupted', input: 'Failure drill',
              detail: 'Worker stopped before processing the saved input.' });
            finish({ error: 'Worker interrupted at intake. Retry with the saved documents.' });
          } else worker.postMessage({ type: 'continue', token });
        } else if (data.type === 'stage') progress.push(data.stage);
        else if (data.type === 'complete') finish({ value: data.result });
        else if (data.type === 'error') finish({ error: data.error });
      });
      worker.addEventListener('error', () => finish({ error: 'Review worker failed to start. Retry the review.' }), { once: true });
      timer = setTimeout(() => finish({ error: 'Review worker timed out. Retry or use shorter documents.' }), 5000);
      worker.postMessage({ type: 'start', token, state: prepared });
    } catch { finish({ error: 'Unable to start a local worker.' }); }
  });
  await update(prior => result.error ? fail(prior, token, result.error, progress) : complete(prior, token, key, result.value));
}

async function submitInputs(flags = {}) {
  if (!el('audit-form').reportValidity()) return;
  const fields = Object.fromEntries(Object.entries(formFields).flatMap(([kind, [text, csv]]) =>
    [[kind, el(text).value], [kind + 'Csv', csv ? el(csv).value : '']]));
  for (const kind of ['quote', 'order']) fields[kind + 'Pdf'] = pdfMaps[kind];
  const docs = await collectDocuments(fields);
  viewed = null;
  dirty = false;
  await update(prior => setDocuments(prior, docs, 'Reviewer registered a new working set. Prior decisions were superseded.'));
  await performRun(flags);
}

async function changeSample(kind, text, description) {
  const doc = await versionDocument(kind, text);
  viewed = null;
  await update(prior => setDocuments(prior, { ...prior.docs, [kind]: doc }, description));
  fillForm();
  render();
  await performRun();
}

async function recordConfirmation(id, text) {
  const finding = state.current?.findings.find(item => item.id === id);
  const check = assessConfirmation(finding?.requirement, text);
  if (!check.accepted) {
    checkFeedback = { key: state.current?.key, checks: check.checks };
    render();
    el('confirmation-checks').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  checkFeedback = null;
  const before = state.seq;
  viewed = null;
  await update(prior => addResolution(prior, id, text));
  if (state.seq === before) throw new Error('This finding is already closed or no longer current.');
  await performRun();
}

for (const scenario of scenarios) {
  const item = create('option', scenario.name);
  item.value = scenario.id;
  select.add(item);
}
select.addEventListener('change', () => execute(() => openCase(scenarios.find(item => item.id === select.value))));
el('audit-form').addEventListener('submit', event => { event.preventDefault(); execute(() => submitInputs()); });
function describePdf() {
  const present = ['quote', 'order'].filter(kind => pdfMaps[kind].length);
  el('pdf-status').textContent = present.length
    ? 'PDF page references active for ' + present.join(' and ') + '.' : '';
}
for (const id of ['quote', 'order', 'notes', 'quote-csv', 'order-csv']) el(id).addEventListener('input', () => {
  if (id === 'quote' || id === 'order') {
    pdfMaps[id] = [];
    describePdf();
  }
  dirty = true;
  viewed = null;
  render();
});
for (const kind of ['quote', 'order']) el(kind + '-csv-file').addEventListener('change', event => execute(async () => {
  const file = event.target.files[0];
  if (!file) return;
  if (!file.name.toLowerCase().endsWith('.csv') || file.size > 24000) {
    throw new Error('Choose a supported CSV below 24 KB. Other files need manual review.');
  }
  const text = await file.text();
  if (text.length > 6000) throw new Error('CSV must be at most 6,000 characters.');
  el(kind + '-csv').value = text;
  dirty = true;
  render();
}));
for (const kind of ['quote', 'order']) el(kind + '-pdf-file').addEventListener('change', event => execute(async () => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const { readPdf } = await import('./pdf-intake.js');
    const { text, pdfLines } = await readPdf(file);
    el(kind).value = text;
    el(kind + '-csv').value = '';
    pdfMaps[kind] = pdfLines;
    describePdf();
    dirty = true;
    viewed = null;
    render();
  } finally { event.target.value = ''; }
}));

button('reset-case', true, () => openCase(currentSample(), true));
button('clear', true, async () => {
  if (window.confirm('Clear all Revision Relay records from this browser?')) {
    await store.clear();
    try { localStorage.removeItem('revision-relay-v1'); } catch { /* Storage is optional. */ }
    await openCase(scenarios[0]);
  }
});
button('drill', true, () => submitInputs({ interrupt: true }));
button('apply-po', true, () => changeSample('order', correctedOrder, 'Added corrected sample purchase order.'));
button('record-sample', true, () => recordConfirmation(state.current.findings
  .find(f => f.confirmable && f.intent === 'condition' && !f.resolved).id, sampleConfirmation));
button('test-stale-confirmation', true, () => recordConfirmation(state.current.findings
  .find(f => f.confirmable && f.intent === 'condition' && !f.resolved).id, staleConfirmation));
button('approve-next', true, () => changeSample('quote', updatedQuote, 'Reviewer registered approved revision 5. Revision 4 decisions are stale.'));
button('preview', false, async () => {
  const buttonResult = state.current;
  const sequence = state.seq;
  const order = await versionDocument('order', buttonResult.correctedOrder);
  // An in-memory worker evaluates the proposed order without writing case state.
  const token = crypto.randomUUID();
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  let timer;
  try {
    const preview = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Correction preview timed out.')), 5000);
      worker.addEventListener('error', () => reject(new Error('Correction preview could not start.')), { once: true });
      worker.addEventListener('message', ({ data }) => {
        if (data.token !== token) return;
        if (data.type === 'checkpoint') worker.postMessage({ type: 'continue', token });
        if (data.type === 'error') reject(new Error(data.error));
        if (data.type === 'complete') resolve(data.result);
      });
      worker.postMessage({ type: 'start', token, state: { ...state, docs: { ...state.docs, order }, resolutions: [] } });
    });
    if (state.seq !== sequence || dirty) return;
    const card = el('hypothetical');
    card.replaceChildren(create('strong', 'Hypothetical · ' + (preview.statusTitle ?? labels[preview.decision][0])),
      create('p', 'Preview only. The saved PO and review history are unchanged.'));
    const list = create('ul');
    for (const plan of buttonResult.planned) list.append(create('li', plan.action));
    card.append(list);
    card.hidden = false;
  } finally { worker.terminate(); clearTimeout(timer); }
});
button('copy-draft', false, async () => {
  const current = state.current;
  const message = ['Hello, could you review these changes against the approved quote?',
    ...current.planned.map(item => '• ' + item.action + (item.evidence.length ? ' [' +
      item.evidence.map(source => source.document + ' ' + source.location).join('; ') + ']' : '')),
    'Thank you.'].join('\n');
  const draft = el('draft');
  draft.value = message;
  draft.hidden = false;
  try { await navigator.clipboard.writeText(message); el('run-status').textContent = 'Correction draft copied.'; }
  catch { draft.focus(); draft.select(); el('run-status').textContent = 'The draft is selected. Copy it to share.'; }
});
button('export', false, async () => {
  const result = viewed ?? state.current;
  if (!result) return;
  const payload = await createReceipt(result,
    !dirty && result.key === state.current?.key ? 'current' : 'historical', el('raw-toggle').checked);
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const anchor = create('a');
  anchor.href = url;
  anchor.download = 'revision-relay-review.json';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

window.addEventListener('pagehide', () => activeWorker?.terminate());
await execute(() => openCase(scenarios[0]));
