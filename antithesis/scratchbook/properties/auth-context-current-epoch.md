# auth-context-current-epoch

## Evidence and focus

Commerce research inspected `scripts/initializers/index.js:43-58` for header and
context publication, `:61-90` for token capture followed by awaited customer-group
lookup/hashing, and `:207-213` for asynchronous authentication handlers.
The source relationship supports an old-completion race hypothesis, not a
reproduced pricing or authorization defect. Focuses: concurrency, identity,
distributed response ordering.

## Scenario and oracle

Start lookup A while authenticated as synthetic shopper A. Log out or switch to
synthetic B, allow the new context to settle, then release A's lookup/hash.
Record origin epoch at lookup creation and compare every later publication to
the current identity epoch. Never log actual tokens; use synthetic epoch IDs.
Backend enforcement of authorization is not tested by a client context check.

## Instrumentation and coverage

Hosted assertion and origin-epoch probe are missing (`existing-assertions.md`).
Context events/header setters are existing observation points, not assertions.
Ordinary identity lifecycle coverage exists at
`cypress/src/tests/b2c/events/auth.spec.js:7-85`, but it is not evidence that
late response orderings were tested.

## Assumptions

The fixture explicitly identifies guest and two synthetic shopper epochs.
Changing website/store is a separate input, not proof that auth changed.

## Open Questions

None for rejecting work from superseded identity epochs.
