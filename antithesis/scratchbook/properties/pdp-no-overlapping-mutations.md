# pdp-no-overlapping-mutations

## Evidence and focus

`blocks/product-details/product-details.js:246-328` disables the button around
an async add/update mutation, captures configuration, and restores state.
`:331-342` independently updates button disabled state from product data and
validity events. `:402-415` refreshes product data after customer-context changes.
Focuses: concurrency, identity transitions, foreground operation ownership.

The interleaving is concrete but a duplicate live mutation was **not**
reproduced. Drop-in/API behavior could change the observed outcome.

## Scenario and oracle

Start a valid product add. Hold its mutation response, trigger a legitimate
data/validity refresh, then click again only if the real control is actionable.
Observe actual add/update API invocation and resolve/reject lifetimes in the
browser, correlated by page/control/operation to synthetic backend requests.
Assert no overlapping frontend API lifetimes. Repeat for update mode.
Distinguish commit, response-send, response-receive and promise settlement:
a server may finish responding while the browser is still awaiting delivery.
A client abort may also leave server work running; the two lifetimes are not
interchangeable.

Do not assert that every repeated add of the same SKU is a duplicate: two
completed, sequential user actions are legitimate.

## Instrumentation and coverage

Hosted assertion missing (`existing-assertions.md`). Add a test observation ID
for the control, API promise-lifecycle hooks, and independent fixture-side
request/commit records. The button's own disabled flag must not be the only
oracle; it is the state under test.

## Assumptions

Single control and document, no scripted API calls bypassing the UI, explicit
frontend API lifetime. Backend idempotency and cross-tab duplicate orders are not
claimed by this property.

## Open Questions

None for overlapping foreground mutations.
