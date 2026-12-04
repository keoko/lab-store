# recommendation-single-flight

## Evidence and focus

`blocks/product-recommendations/product-recommendations.js:157-173` guards
concurrent loading; `:314-336` clears the guard, schedules queued work, and
debounces repeated triggers. `:418-439` subscribes to cart/context/visibility.
Focuses: resource boundaries, concurrency, idempotency.

## Scenario and oracle

Flood context, cart and consent events around delayed render completion and
rejection. Count active `provider.render(ProductList)` lifetimes separately for
each block. `active <= 1` is the safety invariant; do not apply it globally to
unrelated recommendation units or equate it with one underlying HTTP request.

The companion convergence property is essential: an implementation that drops
all later events could satisfy single-flight while showing stale results.

## Instrumentation and coverage

Missing hosted assertion (`existing-assertions.md`). Capture provider invocation,
settlement/rejection and block identity using a test-only bridge. Existing
`isLoading`/debounce logic is the mechanism under test, not an oracle.

## Assumptions

Provider promises define the measured mount lifetime. Internal parallel resource
fetches within one mount are legitimate.

## Open Questions

None for this bounded invariant.
