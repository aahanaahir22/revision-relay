const quote = `Approved quote: Q-714
Revision: 4
Currency: USD
Delivery: 2027-01-22
Item: BEAR-24 | 120 | 25.00
Item: SEAL-11 | 50 | 40.00`;
const order = `Purchase order: PO-6021
Quote reference: Q-714
Revision: 4
Currency: USD
Delivery: 2027-01-22
Item: BEAR-24 | 120 | 25.00
Item: SEAL-11 | 50 | 40.00`;
const base = { quote, order, notes: '' };
export const cases = [
  {
    ...base, id: 'same-total', name: 'Same total, wrong order', detail: 'Stale revision · changed quantities',
    order: order.replace('Revision: 4', 'Revision: 3')
      .replace('120 | 25.00', '160 | 25.00').replace('50 | 40.00', '25 | 40.00'),
    notes: 'Thanks for your help.\nPlease hold shipment until the warehouse opens.',
    expected: 'hold'
  },
  {
    ...base, id: 'clean', name: 'Clean handoff', detail: 'Matching quote and order',
    notes: 'Thank you for your help.', expected: 'ready'
  },
  {
    ...base, id: 'terms', name: 'The buyer’s last line', detail: 'Aligned documents · approval pending',
    notes: 'Please wait for final sign off from procurement.', expected: 'review'
  },
  {
    ...base, id: 'missing', name: 'Incomplete purchase order', detail: 'Currency omitted',
    order: order.replace('Currency: USD\n', ''), expected: 'review'
  },
  {
    ...base, id: 'unknown', name: 'An ambiguous instruction', detail: 'Semantic reviewer abstains',
    notes: 'Proceed per arrangement alpha-seven.', expected: 'review'
  }
];
export const evaluationCases = [
  ...cases,
  { ...base, id: 'currency', order: order.replace('USD', 'EUR'), expected: 'hold' },
  { ...base, id: 'price', order: order.replace('25.00', '26.00'), expected: 'hold' },
  { ...base, id: 'duplicate', order: order + '\nItem: BEAR-24 | 120 | 25.00', expected: 'review' },
  { ...base, id: 'date', order: order.replace('01-22', '01-29'), expected: 'hold' },
  { ...base, id: 'missing-line', order: order.replace('\nItem: SEAL-11 | 50 | 40.00', ''), expected: 'hold' },
  { ...base, id: 'billing', notes: 'Could you change the payment terms before processing?', expected: 'review' },
  { ...base, id: 'date-invalid', order: order.replace('2027-01-22', '2027-02-30'), expected: 'review' },
  { ...base, id: 'reordered', order: order.replace(/(Item: BEAR[^\n]+)\n(Item: SEAL[^\n]+)/, '$2\n$1'), expected: 'ready' },
  { ...base, id: 'quantity', notes: 'Please add extra cases to the order.', expected: 'review' }
];

export const updatedQuote = quote.replace('Revision: 4', 'Revision: 5')
  .replace('Delivery: 2027-01-22', 'Delivery: 2027-01-29');
export const correctedOrder = order;
export const sampleConfirmation = 'For order PO-6021 and quote Q-714 revision 4. The warehouse is open for delivery on 2027-01-22.';
export const staleConfirmation = 'For order PO-6021 and quote Q-714 revision 3. The warehouse is open for delivery on 2027-01-22.';
cases[0].name = 'The $5,000 order that should never ship';
cases[0].detail = 'Follow the same $5,000 order from hold to correction to a reopened review.';
cases.push({
  ...base, id: 'recovery', name: 'Recovery drill', detail: 'Interrupt intake, then retry the same review.',
  expected: 'ready'
});
