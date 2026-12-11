import { auditCase } from './engine.js';

let pending;
self.addEventListener('message', ({ data }) => {
  if (data.type === 'start') {
    pending = data;
    self.postMessage({ type: 'checkpoint', token: data.token, stage: 'Intake & revision' });
    return;
  }
  if (data.type !== 'continue' || !pending || data.token !== pending.token) return;
  const { state, token } = pending;
  pending = null;
  try {
    const result = auditCase(state, { onStep: stage => self.postMessage({ type: 'stage', token, stage }) });
    self.postMessage({ type: 'complete', token, result });
  } catch (error) {
    self.postMessage({ type: 'error', token, error: error.message });
  }
});
