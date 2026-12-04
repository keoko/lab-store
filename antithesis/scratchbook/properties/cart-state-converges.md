# cart-state-converges

## Evidence and focus

`scripts/initializers/index.js:141-145,187-188` persists observed cart IDs;
`blocks/header/header.js:361-380` derives the badge from cart data.
`test/bombadil/specification.mjs:119-128` implements local cache/badge formulas;
`test/bombadil/policy.mjs:36-46` checks item UIDs/quantities and total sum.
`cypress/src/tests/b2c/verifyCartUndo.spec.js:64-80` covers undo on a normal path.
Focuses: integrity, response ordering, replay, independent state.

## Scenario and oracle

Interleave synthetic add/update/remove/undo operations, record fixture
acceptances, then drain requests and stop new actions. Compare current cart
identity, item UID multiset, quantities and total quantity across the independent
fixture ledger, cart UI, cache and badge. In an empty cart, an absent badge is
acceptable; in a known nonempty cart, disappearance cannot satisfy convergence.
Assert only settled-state agreement, not linearizability of every transient UI.

## Instrumentation and coverage

**Partially present** as Bombadil local-state formulas, **missing** as hosted
assertions and independent-ledger correlation (`existing-assertions.md`).
The existing badge formula allows disappearance and null cache. The new checker
needs required-presence conditions plus a ledger not reconstructed from the UI.
Unit fixtures cover temporal cache mismatch at
`test/bombadil/cart-cache-property.test.mjs:65-75`; they were not run here.

## Assumptions

Fixture quantities and explicit operation ordering are authoritative; price,
tax, promotions and server merge rules are excluded. For uncertain/lost replies,
reconcile fixture acceptances before selecting the expected settled revision.

## Open Questions

None under the fixed synthetic quantity/identity model.
