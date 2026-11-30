# single-order-per-intent

## Evidence and focus

`blocks/commerce-checkout/commerce-checkout.js:165-181` awaits placement; copied
`scripts/__dropins__/storefront-checkout/containers/PlaceOrder.js:3` supplies
the submission callback. `scripts/__dropins__/storefront-order/api.js:243-249`
sends a cart-ID placement mutation and emits success/reset events.
Focuses: idempotency, ambiguous outcomes, user intent, partial failure.

Neither a missing visible wrapper intent key nor these source paths proves that
the absent backend permits duplicate commits. This is a proposed integration
contract whose backend/retry policy is unresolved, not a confirmed defect.

## Scenario and oracle

Assign a controller purchase-intent ID, permit repeated clicks/reconciliation
according to the agreed policy, and count independently recorded fake commits.
Suppress the first success response after the fixture accepts it.
Do not count requests as orders, or use frontend events/session counters as the
commit oracle. Do not have the fixture unconditionally enforce deduplication
and then describe its own invariant as a frontend success.

Use configurable backend behavior only after agreeing which behavior the
production-facing contract permits. Keep request-overlap and commit-uniqueness
observations separate.

## Instrumentation and coverage

Missing hosted commit checker, intent correlation and authoritative oracle
(`existing-assertions.md`). Existing `atMostOneTestOrder` counts observed events
(`test/bombadil/checkout-specification.mjs:34-40,121`); the one-shot action
prevents retries (`test/bombadil/checkout-order-specification.mjs:7-35`).

## Assumptions

P1 candidate, gated on a protocol-policy decision. Not a P0 claim about actual
backend exactly-once processing. Fake orders only.

## Open Questions

- What cart-consumption/idempotency and user retry policy define one purchase
  intent when an acknowledgement is lost? `(needs human input)` This determines
  whether recovery should reconcile, retry with a key, or refuse another submit.

### Investigation Log

#### What defines one intent under an ambiguous acknowledgement?

- Examined: wrapper placement path, copied cart-ID mutation, event order and
  the one-shot order harness cited above.
- Found: client orchestration and a harness that avoids retries; the copied
  operation does not establish backend commit/idempotency semantics.
- Not found: Commerce server implementation or an authoritative retry/cart
  consumption contract in the scoped evidence.
- Conclusion: needs human input; do not implement a supposedly authoritative
  duplicate-order oracle until the protocol model is agreed.
