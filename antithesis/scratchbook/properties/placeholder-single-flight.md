# placeholder-single-flight

## Evidence and focus

`scripts/commerce.js:410-453` initializes shared state and deduplicates composite
and resource keys. `:458-482` fetches/caches resources, catches failure, and
clears pending resource promises. `:495-559` merges results and clears the
composite promise. Focuses: shared initialization, resource limits, replay.

## Scenario and oracle

Use a fixed root/fallback and overlap two consumers for the same placeholder
resource while a third block requests another resource. Record active requests
by their fully resolved URL at the fixture. They must not exceed one for the
same resource. Derive each completed caller's expected output from the actual
successful resource/fallback responses: an intentional failed resource can
contribute `{}`, but a healthy successful resource must contribute its labels.
Never infer resource success merely because the wrapper promise resolved, and
never blanket-exempt every empty output.
After a rejected resource completes, issue a new caller to confirm a new fetch
can occur and its full healthy fixture labels are returned; no retry is demanded
before the previous request settles.

Distinct resource namespaces may legally overwrite shared merged objects under
the current shallow-merge implementation. This property does not invent a
cross-root or deep-merge guarantee.

## Instrumentation and coverage

Hosted assertion missing, per `existing-assertions.md`. Use fixture logs and a
test-only helper result bridge. Do not compare promise identity: an `async`
function can return distinct wrapper promises around the same underlying work.

## Assumptions

One document, unchanged root/fallback configuration, valid placeholder shapes.
Pure merge/schema cases belong in deterministic unit coverage.

## Evaluation refinement

AF-1 identified that the original expected-label clause would falsely reject
documented `{}` degradation on fetch failure. The revised oracle is outcome-aware
without weakening the unconditional single-flight bound.

## Open Questions

None in the bounded contract.
