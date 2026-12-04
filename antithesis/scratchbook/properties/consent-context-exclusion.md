# consent-context-exclusion

## Evidence and focus

Sources: `scripts/commerce.js:18-27` retains the last consent notification;
`scripts/consent-check.js:16-23,30-45` implements the placeholder decision and
one-shot analytics import; `blocks/product-recommendations/product-recommendations.js:53-55,96-98`
returns before reading histories without consent. Request construction at
`:190-219` gates cart SKUs and inferred price separately from contextual/authored
product fields. Consent changes schedule reloads at `:338-345`.
Focuses: protocol contracts, lifecycle, boundary enforcement.

The README explicitly permits history recording before consent
(`README.md`, Analytics loading; `scripts/commerce.js:737-776`). Do not assert
"no storage before consent", "no recommendations without consent", or a complete
CMP revocation guarantee.

## Scenario and oracle

Seed synthetic view/purchase histories, decorate before/after notification, and
deliver consent changes while the 300 ms timer or provider mount is pending.
Record a request snapshot at **construction** with consent generation. Assert
that a false decision implies absent personal fields, while authored
`currentsku/currentprice` remain allowed. Distinguish an old in-flight accepted
request from a newly constructed denied one.

## Instrumentation and coverage

`existing-assertions.md` has no corresponding hosted assertion. Existing Cypress
consent/recommendation tests provide example-based coverage, not arbitrary event
ordering. Add a test-only wrapper at the ProductList provider boundary carrying
the constructed context and decision generation to the workload. No credentials
or real histories should enter logs.

## Assumptions

This is a request-context boundary, not a guarantee of recalling previously sent
traffic or deleting already recorded histories.

## Open Questions

None within the specified boundary.
