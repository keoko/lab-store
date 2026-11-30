# optional-fragment-isolation

## Evidence and focus

`scripts/scripts.js:120-148` starts auto-fragment imports/fetches without waiting
for their insertion before other main decoration. `blocks/fragment/fragment.js:18-43`
decorates detached content; `:46-69` replaces/unwraps the destination section.
`blocks/enrichment/enrichment.js:42-70` inserts matching fragment sections.
Focuses: lifecycle, protocol degradation, wildcard DOM ownership.

## Scenario and oracle

Use an optional fragment in its own authored section, separate from a mounted
cart control. Hold its response until after commerce readiness, then fail it or
return malformed fragment content while cart events continue.
The originally observed cart control must stay connected and keep its identity.
Also perform a later successful cart interaction to avoid a detached-but-copied
DOM giving false confidence.

This property does not require missing optional content to appear or forbid
appropriate error logging. Missing mini-cart/checkout content is not optional.

## Instrumentation and coverage

Missing hosted assertion (`existing-assertions.md`). DOM element identity and a
workload-side mutation log are sufficient. Start the safety check only once the
unrelated control has mounted.

## Assumptions

The synthetic content model explicitly places the optional fragment outside the
cart control subtree. Author intentionally replacing that subtree is excluded.

## Open Questions

None within the synthetic optional-content contract.
