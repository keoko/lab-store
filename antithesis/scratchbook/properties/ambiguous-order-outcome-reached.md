# ambiguous-order-outcome-reached

## Evidence and focus

Placement awaits an external result at
`blocks/commerce-checkout/commerce-checkout.js:165-181`; copied order mutation and
success emission are at `scripts/__dropins__/storefront-order/api.js:243-249`.
The existing one-shot driver does not retry unknown outcomes
(`test/bombadil/checkout-order-specification.mjs:7-35`).
Focuses: partial failure, reachability, wildcard observation gaps.

## Scenario and oracle

The fixture appends an accepted fake order to its ledger, then deliberately
suppresses/fails the response. The controller correlates that commit with the
frontend's failed/unknown outcome and emits `Reachable` from one logical marker
site. A dropped request before commit does not qualify.

This assertion only proves that the interesting ambiguous outcome was exercised;
it proves neither idempotency nor successful recovery.

## Instrumentation and coverage

Hosted marker and correlated fixture/client outcome bridge are missing
(`existing-assertions.md`). The marker lives in the controller, not an
automatically instrumented browser branch. It complements the gated
`single-order-per-intent` safety contract without answering its retry question.

## Assumptions

The fixture ledger survives response suppression and contains only synthetic
orders. Basic network-fault availability is sufficient; deterministic fixture
response suppression can exercise the outcome without node termination.

## Open Questions

None for reaching this outcome; retry semantics belong to the companion
property.
