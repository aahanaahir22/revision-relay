# Revision Relay

**Elevator pitch**  
A correct order can become stale before it ships. Revision Relay checks quotes, purchase orders, and buyer confirmations, then gives the next team a receipt it can verify.

**Built with**  
JavaScript, Web Workers, IndexedDB, PDF.js, Naive Bayes, HTML, CSS, Node.js

**Try it out**  
- https://revision-relay.cottonpastry64.chatgpt.site/
- https://revision-relay.cottonpastry64.chatgpt.site/verify
- https://github.com/aahanaahir22/revision-relay
- https://revision-relay.cottonpastry64.chatgpt.site/architecture#walkthrough

## Inspiration

Sales teams often receive the quote, purchase order, and latest instructions as separate attachments. A matching total can hide a changed item. An approval for yesterday’s terms can also be forwarded after those terms change. We wanted to make both mistakes visible before fulfilment.

## What it does

Revision Relay checks documents and buyer notes, shows people the source lines, and suggests the smallest corrections needed. It checks whether a reply refers to the exact order, quote revision, and delivery date before it can resolve a shipping condition. The next team can verify a redacted receipt against the quote they have. If the quote changes, the previous receipt stops matching.

## How we built it

A browser worker runs document intake, structured comparison, buyer-note routing, and a decision policy. IndexedDB stores the case timeline, and SHA-256 binds outcomes to their inputs and versions. PDF.js extracts selectable text locally, retaining page references. The note router uses compact word and character features and routes uncertain evidence for review.

## What was hard

A buyer can say “the warehouse is open” and still be talking about the wrong order or day. That forced us to separate the words of a confirmation from the revision it actually covers. The same principle applies in the receipt verifier. A meaningful decision needs both a clear outcome and a known input.

## What we’re proud of

Both documents in the signature case total $5,000. The app catches changed quantities, rejects a plausible reply for revision 3, records a valid reply for revision 4, and catches the handoff becoming stale again when revision 5 arrives. The published evaluation and test suite show what was checked and where the prototype abstains.

## What’s next

Evaluate on a wider set of anonymized procurement documents and connect approval to a source-of-record integration.

## Components

Mozilla PDF.js 5.7.284, Apache-2.0. The app uses standard browser APIs. Synthetic fixtures, the code, setup steps and the evaluation are available in the linked repository.
