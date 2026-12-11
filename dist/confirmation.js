const patterns = {
  warehouse: {
    subject: /\b(?:warehouse|dock|receiving)\b/i,
    affirmative: /\b(?:is open|has reopened|now open|ready to receive|accepts? delivery|cleared to receive)\b/i,
    title: 'Awaiting warehouse confirmation',
    action: 'Ask the buyer to confirm the receiving site is open for the quoted delivery date.'
  },
  procurement: {
    subject: /\b(?:procurement|purchasing|buyer)\b/i,
    affirmative: /\b(?:has approved|approved|has signed off|signed off|granted approval)\b/i,
    title: 'Awaiting procurement sign-off',
    action: 'Request the procurement approval for this order and quote revision.'
  }
};

// Approval is always recorded by the reviewer. These checks only screen explicit scope and wording.
export function confirmationRequirement(segment, label, scope) {
  if (!scope.quoteId || !scope.orderId || !scope.revision) return null;
  const text = segment.span;
  let kind;
  if (label === 'delivery' && segment.intent === 'condition' && patterns.warehouse.subject.test(text)) {
    kind = 'warehouse';
  } else if (label === 'approval' &&
      /\b(?:procurement|purchasing|sign[ -]?off|approval)\b/i.test(text) &&
      (segment.intent === 'condition' || /\b(?:wait|pending|await|before|until|require|do not)\b/i.test(text))) {
    kind = 'procurement';
  }
  if (!kind) return null;
  return { kind, quoteId: scope.quoteId, orderId: scope.orderId, revision: scope.revision,
    date: kind === 'warehouse' ? scope.date : null, title: patterns[kind].title, action: patterns[kind].action };
}

function literalPresent(text, literal) {
  const escaped = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp('(?:^|[^a-z0-9-])' + escaped + '(?=$|[^a-z0-9-])', 'i').test(text);
}

export function assessConfirmation(requirement, text) {
  if (!requirement || typeof text !== 'string' || text.length > 1000 || !text.trim()) {
    return { accepted: false, checks: [{ label: 'Provide a confirmation for this specific finding.', pass: false }] };
  }
  const { quoteId, orderId, revision, date, kind } = requirement;
  const pattern = patterns[kind];
  if (!pattern) return { accepted: false, checks: [{ label: 'Unsupported confirmation type.', pass: false }] };
  const revisions = [...text.matchAll(/\b(?:quote\s+)?(?:revision|rev\.?|r)\s*[:#]?\s*(\d+)\b/gi)].map(match => match[1]);
  const dates = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(match => match[0]);
  const quotes = [...text.matchAll(/\bquote\s*[:#]?\s+([A-Z0-9]+(?:-[A-Z0-9]+)+)\b/gi)].map(match => match[1]);
  const orders = [...text.matchAll(/\b(?:PO|purchase order|order)\s*[:#]?\s+([A-Z0-9]+(?:-[A-Z0-9]+)+)\b/gi)].map(match => match[1]);
  const matchingReference = (value, references) => literalPresent(text, value) &&
    references.every(reference => reference.toUpperCase() === value.toUpperCase());
  const sentences = text.split(/(?<=[.!?;])\s+|\r?\n/).filter(Boolean);
  const evidence = sentences.find(sentence => pattern.subject.test(sentence) && pattern.affirmative.test(sentence));
  const unresolved = /\b(?:not|never|no|cannot|pending|awaiting|unless|until|provisional|subject to|conditional|if|might|could|needs?)\b|\b(?:isn['’]t|can['’]t|don['’]t|hasn['’]t|won['’]t|unconfirmed|closed|rejected|denied|revoked|withdrawn)\b/i;
  const checks = [
    { label: 'Matches order ' + orderId, pass: matchingReference(orderId, orders) },
    { label: 'Matches quote ' + quoteId, pass: matchingReference(quoteId, quotes) },
    { label: 'Matches revision ' + revision, pass: revisions.length > 0 && revisions.every(value => value === revision) },
    ...(date ? [{ label: 'Matches delivery date ' + date, pass: dates.length > 0 && dates.every(value => value === date) }] : []),
    { label: kind === 'warehouse' ? 'Expressly confirms receiving availability'
      : 'Expressly confirms procurement approval', pass: Boolean(evidence) && !unresolved.test(text) }
  ];
  return { accepted: checks.every(check => check.pass), checks };
}
