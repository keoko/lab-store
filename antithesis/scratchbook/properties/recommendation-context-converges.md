# recommendation-context-converges

## Evidence and focus

`blocks/product-recommendations/product-recommendations.js:145-173` maintains
`recommendationList`, `isLoading`, and `reloadPending`. The provider result only
assigns the list when its awaited render completes (`:225-313`).
`updateContext` requests a forced reload only when a list already exists
(`:365-385`). The `finally` block schedules another load only for a pending
forced reload (`:314-320`).
Focuses: concurrency, lifecycle transitions, failure recovery.

This creates a concrete timing hypothesis: a context update during the first
pending mount may not force the replacement that a post-mount update would.
It is **not** a confirmed rendered-UI defect; provider internals and a full
runtime reproduction were not evaluated for this scenario.

## Scenario and oracle

Mount a valid synthetic unit with context A. Hold its provider response, then
send a meaningful cart or same-product price update B. Release A, stop new
events, and restore all dependencies. The final ready list must use B's request
generation. The checker must inspect captured request context plus actual
rendered synthetic item identity; a promise resolving is not sufficient.

Use the catalog's session-level `Sometimes` witness and separate terminal
`Always` obligation check. Do not allow an earlier good generation to hide the
later stuck one.

## Instrumentation and coverage

Missing hosted assertion and missing request-generation/ready observation
bridge, per `existing-assertions.md`. Existing Cypress context tests are useful
fixtures. A test provider wrapper can hold initial rendering and expose exact
generations without changing production or vendored files.

## Assumptions

The unit is valid, visible, and returns recommendations for both contexts;
ineligible/no-product responses are not treated as liveness failures.

## Open Questions

None for the synthetic generation contract.
