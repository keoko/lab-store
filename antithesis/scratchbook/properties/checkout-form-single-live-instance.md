# checkout-form-single-live-instance

## Evidence and focus

The form registry stores an instance after awaited rendering
(`blocks/commerce-checkout/containers.js:143-155`). Registry-aware removal is at
`:165-172`, whereas checkout wrapper form removal/local reference updates occur
at `blocks/commerce-checkout/commerce-checkout.js:242-286`.
Focuses: resource ownership, lifecycle, concurrency.

## Scenario and oracle

Overlap two accepted checkout updates while a required form is still rendering.
After rendering settles, enumerate connected form instances and registry
references: exactly one must correspond to each form required by the accepted
snapshot. A disconnected retained reference must not satisfy the check.
Only add physical/virtual/physical transition sequences after deciding whether
that in-document lifecycle is supported.

Before any render begins, register a controller-owned bounded recovery
obligation. Once dependencies recover and a quiet phase begins, every required
render must settle and its control become usable by the 30-second pilot budget.
Evaluate `Always` with the distinct ID
`checkout-form-single-live-instance:quiet-forms` even if no render success event
was ever observed. This closes the vacuous case where a permanently pending
render avoids the post-settlement uniqueness check entirely.

This is a hypothesis; no duplicate-form or failed-remount defect was reproduced.

## Instrumentation and coverage

Missing hosted assertion and render/registry bridge (`existing-assertions.md`).
Existing checkout actions requery inputs after rendering
(`test/bombadil/checkout-specification.mjs:56-70`), which does not establish
uniqueness or registry liveness.

## Assumptions

Evaluate after all observed renders settle; transient replacement is legitimate.

## Open Questions

- Is physical-to-virtual-to-physical transition supported without navigation?
  `(needs human input)` This determines whether the lifecycle sequence is a valid
  contract test or a requirement for a new feature.

### Investigation Log

#### Is physical-to-virtual-to-physical transition supported without navigation?

- Examined: the registry/render/remove paths and cart-type branches cited above;
  existing physical/virtual Cypress coverage and Bombadil requery evidence
  supplied by the research threads.
- Found: wrapper code contains type-dependent form removal; tests exercise
  checkout forms but do not establish this exact in-document round trip.
- Not found: an explicit supported-lifecycle contract in the scoped evidence.
- Conclusion: needs human input; retain ordinary overlapping-render uniqueness
  in the pilot and gate the type-transition extension.
