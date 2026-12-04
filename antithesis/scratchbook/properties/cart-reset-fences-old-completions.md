# cart-reset-fences-old-completions

## Evidence and focus

Copied cart initialization/merge publishes after awaited retrieval at
`scripts/__dropins__/storefront-cart/api.js:88`; update/reset behavior is at
`:113`. Wrapper website clearing and event-driven ID persistence are at
`scripts/initializers/index.js:141-145,174-188`. These minified copied lines
contain substantial implementations. Focuses: reset lifecycle, stale writes,
identity-state isolation.

## Scenario and oracle

Hold an old cart fetch, merge, or mutation response. Reset/logout and create a
new epoch. Release the old response, observing cache, cart cookies, publication
events and subsequent request identity. Reject application of the old epoch.
Allow legitimate post-login merge operations initiated within the new epoch;
the oracle must not forbid them just because a guest cart ID appears.

This is a candidate race, not a confirmed stale-cart defect.

## Instrumentation and coverage

Missing request/publication epochs and hosted assertion
(`existing-assertions.md`). Existing wrapper event/cookie hooks provide
observability; they need correlation. The harness research found no isolated
late-reset-completion test in the scoped tests. Cache consistency alone cannot
identify a well-formed cart from the wrong epoch.

## Assumptions

Epoch changes are explicitly driven and recorded by the controller. No claim is
made about multi-tab coordination or server logout invalidation.

## Open Questions

None for deliberately superseded fixture epochs.
