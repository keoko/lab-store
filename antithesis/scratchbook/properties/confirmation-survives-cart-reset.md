# confirmation-survives-cart-reset

## Evidence and focus

Copied order code emits placement before cart reset
(`scripts/__dropins__/storefront-order/api.js:249`). The wrapper suppresses some
empty-cart redirects using retained placement state
(`blocks/commerce-checkout/commerce-checkout.js:81-86`), clears drafts and
transitions at `:315-333`. Confirmation replaces its DOM before awaited
initialization (`blocks/commerce-checkout-success/commerce-checkout-success.js:246-263`).
Focuses: terminal lifecycle, asynchronous cleanup, correlation.

## Scenario and oracle

Commit one fake order, deliver placement then reset/null cart, delay successful
confirmation initialization, and deliver an older checkout response.
After a healthy quiet period require matching order ID/URL/view and cleared
address drafts. A generic error or a previous order's confirmation cannot
discharge this obligation. Use the independent fake commit as the expected ID.

No reset/confirmation regression was reproduced during research.

## Instrumentation and coverage

Missing hosted commit/view correlation (`existing-assertions.md`).
`test/bombadil/checkout-specification.mjs:123-127` accepts confirmation OR error,
so is only a partial completion oracle.
Normal confirmation detail assertions exist at
`cypress/src/tests/b2c/verifyGuestUserCheckoutWithoutPaymentServices.spec.js:110-119`.
Capture event generations, history, draft keys and final rendered order data.

## Assumptions

Order-details fixture eventually returns success for the committed fake order.
Permanent external service failure is not required to produce confirmation.

## Open Questions

None within the successful fixture-recovery contract.
