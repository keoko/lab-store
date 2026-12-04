# initial-page-recovers

## Evidence and focus

`scripts/commerce.js:570-595` reads/validates session configuration, fetches on
miss, and writes the new configuration. `scripts/scripts.js:207-235` starts
commerce initialization and catches errors; `:267-271` sequences page loading.
`scripts/aem.js:535-565` marks blocks loaded after catching decorator errors.
Focuses: initialization lifecycle, degradation, recovery, observability.

## Scenario and oracle

Boot with a missing configuration response, record the failed attempt, restore
the synthetic service, ensure storage is writable, and navigate to a fresh
document. Require the fixture store's product/cart controls to perform a
non-order operation successfully within the quiet deadline.

A `loaded` attribute, visible body, HTTP 200, or error-page completion alone
cannot satisfy readiness. Same-document automatic retry is deliberately not
assumed. Persistent storage denial is a different scenario, not something a
healthy service response fixes.

## Instrumentation and coverage

Hosted recovery assertion missing (`existing-assertions.md`); Bombadil usability
properties are a partial oracle. Use actual DOM operation and fixture response
correlation. Do not modify vendored `scripts/aem.js`.

## Assumptions

Healthy synthetic content/config/placeholders and writable browser storage after
the recovery boundary. The fresh document is part of the workload.

## Open Questions

None under these explicit recovery conditions.
