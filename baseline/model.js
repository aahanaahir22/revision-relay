// Original training examples for an operational routing classifier.
// The labels route buyer instructions to a reviewer; they do not authorize changes.
export const training = {
  delivery: [
    'please delay shipment until next week', 'push the delivery date to friday',
    'ship the first batch early', 'hold the rest until the receiving dock opens',
    'send to a different warehouse', 'reroute to our alternate shipping address',
    'split shipment into separate deliveries', 'deliver after our warehouse reopens',
    'bring the delivery forward by three days', 'ship one batch now and hold the balance',
    'please postpone the shipment', 'we need delivery before monday'
  ],
  quantity: [
    'increase the number of cases', 'reduce the requested quantity',
    'send fewer units than ordered', 'substitute the second product',
    'add two pallets to the order', 'remove one carton from the shipment',
    'we only need half the units', 'replace this sku with the newer model',
    'change the pack size to twelve', 'switch the item to a smaller size',
    'can we order extra cases', 'replace the blue units with red units'
  ],
  billing: [
    'use our new billing address', 'send the invoice to our finance team',
    'change payment terms to net sixty', 'apply a discount before invoicing',
    'use the updated purchase price', 'split the invoice between cost centers',
    'do not charge the shipping fee', 'bill our parent company instead',
    'pay in a different currency', 'revise the invoice total before processing',
    'change the invoicing contact', 'please apply our credit to this invoice'
  ],
  approval: [
    'hold the order pending sign off', 'do not release until my manager approves',
    'waiting for procurement approval', 'this order is provisional',
    'subject to final approval', 'we still need written confirmation',
    'please wait for the signed authorization', 'order is conditional on approval',
    'do not process without a purchase release', 'keep on hold until we confirm',
    'the order is awaiting approval', 'release only after final sign off'
  ],
  routine: [
    'thank you for your help', 'thanks for the update', 'many thanks',
    'thank you for your support', 'thanks for your assistance',
    'thanks again for your help', 'best regards', 'kind regards',
    'appreciate your help and support', 'thank you very much',
    'thank you for your time', 'thanks for your help today'
  ]
};

function features(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return [...words, ...words.slice(1).map((word, i) => words[i] + ':' + word)];
}

const vocabulary = new Set();
const groups = Object.entries(training).map(([label, examples]) => {
  const counts = new Map();
  for (const feature of examples.flatMap(features)) {
    vocabulary.add(feature);
    counts.set(feature, (counts.get(feature) ?? 0) + 1);
  }
  return { label, counts, total: [...counts.values()].reduce((a, b) => a + b, 0) };
});

export function classify(text) {
  const tokens = features(text).filter(token => vocabulary.has(token));
  if (new Set(tokens).size < 2) return { label: 'uncertain', score: 0 };
  const ranked = groups.map(group => ({
    label: group.label,
    likelihood: tokens.reduce((sum, token) =>
      sum + Math.log(((group.counts.get(token) ?? 0) + 1) /
        (group.total + vocabulary.size)), 0)
  })).sort((a, b) => b.likelihood - a.likelihood);
  const best = ranked[0];
  const score = 1 / ranked.reduce((sum, candidate) =>
    sum + Math.exp(candidate.likelihood - best.likelihood), 0);
  // Routine language can clear review only if every word is familiar to that class.
  const routineCounts = groups.find(group => group.label === 'routine').counts;
  const routineOnly = features(text).every(token => token.includes(':') || routineCounts.has(token));
  const confident = score >= 0.7 && (best.label !== 'routine' || routineOnly);
  return { label: confident ? best.label : 'uncertain', score };
}
