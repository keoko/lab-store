# addresses-settled-before-submit

## Evidence and focus

Shipping and billing setters independently debounce updates at
`blocks/commerce-checkout/containers.js:730-744,770-781`.
`blocks/commerce-checkout/constants.js:10-12` defines separate 1000 ms mutation
and 500 ms notification timing. Copied busy accounting starts when delayed
work runs (`scripts/__dropins__/storefront-checkout/lib/utils.js:3`); the
placement container consumes busy state
(`scripts/__dropins__/storefront-checkout/containers/PlaceOrder.js:3`).
Focuses: concurrency, lifecycle, integrity of submitted intent.

## Scenario and oracle

Complete a valid shipping edit, then a later valid billing edit. Arrange for
the first mutation to settle before the second debounce fires. Attempt submit.
Use a scheduled-plus-in-flight address revision ledger, not merely an HTTP
request count. At dispatch, the submitted fake-order address must equal the
latest complete valid input revision. Invalid/incomplete edits are excluded.

There is a concrete timing window to test, but form revalidation might prevent
it in practice; no stale-address order was reproduced.

## Instrumentation and coverage

Missing hosted checker and scheduled-work revision bridge
(`existing-assertions.md`). Existing address actions at
`test/bombadil/checkout-specification.mjs:29-107` exercise edits/requery, not this
adversarial submit window. Add observations at address scheduling and placement,
plus the independent fixture's consumed address snapshot.

## Assumptions

Only fake orders and fully valid fixture addresses. UI disabling is not the
oracle; actual placement dispatch and consumed revisions are.

## Open Questions

None within the latest-complete-valid-address contract.
