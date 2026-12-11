import { classify, training } from './model.js';

// Compact character/word model trained from local examples plus operational aliases.
// The first model is the existing word/bigram baseline. The compact model is used for
// clauses with a clear operational meaning, including inflections and paraphrases.
const aliases = {
  delivery: 'fulfil fulfillment fulfilment fulfillment ship shipping shipments delivery deliver warehouse dock dispatch arrival courier postpone delay freight schedule hold shipment',
  quantity: 'quantity quantities units cases cartons boxes packs pallets substitute sku item product replace extra increase fewer reduce count sizes',
  billing: 'billing invoice invoices invoicing currency payment payable surcharge pricing discount tax charges fees credit finance refund',
  approval: 'approve approval approved authorization clearance provisional signoff procurement signature confirmation confirm',
  routine: 'hello hi thanks thank regards appreciate help support assistance time'
};
const stop = new Set('a an the for and or of is be our we on to my you before with after this please can could it us at from'.split(' '));
const wordset = text => text.toLowerCase().match(/[a-z]+/g) ?? [];
function grams(text) {
  const result = new Set();
  for (const word of wordset(text)) {
    if (stop.has(word) || word.length < 3) continue;
    result.add(word);
    const padded = '^' + word + '$';
    for (let i = 0; i + 3 <= padded.length; i++) result.add('~' + padded.slice(i, i + 3));
  }
  return result;
}
const profiles = Object.entries(training).map(([label, examples]) => {
  const all = grams(examples.join(' ') + ' ' + aliases[label]);
  const strong = new Set(wordset(aliases[label]));
  return { label, all, strong };
});
const operational = profiles.filter(profile => profile.label !== 'routine');
const semanticPredict = text => {
  const sample = grams(text);
  const words = wordset(text);
  if (words.length < 3) return null;
  const ranks = operational.map(profile => ({
    label: profile.label,
    score: [...sample].reduce((total, feature) => total + Number(profile.all.has(feature)), 0) /
      Math.max(1, sample.size),
    anchors: [...new Set(words)].filter(word => profile.strong.has(word)).length
  })).sort((a, b) => (b.anchors - a.anchors) || b.score - a.score);
  const [best, next] = ranks;
  return best.anchors >= 2 && best.anchors > next.anchors && best.score >= 0.36 ? best : null;
};

export function classifyClause(text, baseline = classify) {
  const base = baseline(text);
  const semantics = semanticPredict(text);
  if (base.label === 'routine') return { ...base, route: 'baseline' };
  if (base.label !== 'uncertain' && semantics && semantics.label !== base.label) {
    return { label: 'uncertain', score: 0, route: 'disagreement' };
  }
  if (base.label !== 'uncertain') return { ...base, route: 'baseline' };
  if (semantics) return { label: semantics.label, score: semantics.score, route: 'compact-semantic' };
  return { label: 'uncertain', score: 0, route: 'abstention' };
}

export function clauses(text) {
  const segments = [];
  for (const [line, raw] of text.split(/\r?\n/).entries()) {
    // Keep conditional and negated phrases intact, and split separate imperatives.
    const matches = raw.matchAll(/[^;.!?]+(?:[.!?]+|(?=;)|$)/g);
    for (const match of matches) {
      const grouped = match[0].split(/\band\s+(?=(?:please\s+)?(?:change|send|ship|hold|add|remove|wait|deliver|bill|increase|reduce|replace)\b)/i);
      let search = match.index;
      for (const piece of grouped) {
        const start = raw.indexOf(piece, search);
        search = start + piece.length;
        const span = piece.trim();
        if (!span) continue;
        const column = start + piece.indexOf(span) + 1;
        const condition = /\b(?:until|unless|pending|subject to|conditional on|only (?:after|if)|provided that)\b/i.test(span);
        const confirmation = /\b(?:confirmed|approved|has signed|was approved|is open)\b/i.test(span);
        const negated = /\b(?:not|never|cannot|no|don['’]t|can['’]t)\b/i.test(span);
        segments.push({ line: line + 1, column, span, raw,
          intent: condition ? 'condition' : confirmation && !negated ? 'confirmation' : 'request', negated });
      }
    }
  }
  return segments;
}
