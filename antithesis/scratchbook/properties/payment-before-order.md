# payment-before-order

## Evidence and focus

`blocks/commerce-checkout/commerce-checkout.js:147-175` checks card form state,
awaits card submission and only then places an order.
`scripts/initializers/payment-services.js:16-20` reads the customer token through
a callback. Focuses: protocol prerequisites, identity epochs, partial failure.

## Scenario and oracle

In an isolated fake-card fixture, invalid/unrendered card forms or a rejected
submission must issue no order request. Delay successful fake submission, change
cart/identity/payment selection, and release it. Compare each order dispatch to
the independent fake-payment ledger's successful epoch.
The fixture defines strict no-cross-epoch reuse; this is not a claim about a
real provider's tokenization lifetime or financial settlement.

## Instrumentation and coverage

Hosted checker and fake-card action/provider are missing
(`existing-assertions.md`). The current order guard only supports offline
`checkmo` (`test/bombadil/checkout-policy.mjs:10-30`), so fake-card scenarios need
a separate isolated-only path. Existing hosted-card happy-path coverage is at
`cypress/src/tests/b2c/verifyGuestUserCheckout.spec.js:112-124`.

## Assumptions

No real card data, provider traffic, tokenization or money movement.

## Open Questions

- What real provider token reuse/epoch policy should replace the strict
  fake-card model in a later integration test? `(needs human input)` This changes
  which identity/cart changes invalidate a successful token.

### Investigation Log

#### What real provider token reuse/epoch policy applies?

- Examined: placement preconditions, awaited payment flow, dynamic auth callback,
  offline order guards, and the scoped happy-path card test listed above.
- Found: client ordering and card-validity checks, but no real provider protocol
  implementation or token-lifetime contract in the inspected repository paths.
- Not found: an authoritative cross-identity/cart token-reuse policy.
- Conclusion: needs human input for real-provider integration; the synthetic
  strict-epoch test is implementable without that answer.
