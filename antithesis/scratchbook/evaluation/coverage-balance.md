---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Coverage-balance evaluation

## Summary

All 19 properties and the complete SUT analysis/topology were reviewed as one
portfolio. Scope answer, verbatim: "Just this directory". Safety, progress and
reachability are represented, but several risks already identified by discovery
have no meaningful corresponding contract. Findings below concern proposed
coverage, not demonstrated application defects.

## Findings

### CB-1 — Browser-storage degradation is identified but not covered

- **Properties:** Catalog-wide; adjacent to `initial-page-recovers`,
  `consent-context-exclusion`, `cart-state-converges`.
- **Scope:** Catalog-wide.
- **Evidence:** `sut-analysis.md:83-100` identifies corrupt history JSON and
  denied storage access, and its Failure and degradation modes prioritizes
  broken/denied storage. `deployment-topology.md:138-146` explicitly supports
  storage faults. In contrast,
  `properties/initial-page-recovers.md`, Scenario and oracle, restores writable
  storage and explicitly calls persistent denial a different scenario.
  Consent checks field exclusion; cart convergence assumes a fixed independent
  model. Neither defines storage-degradation behavior.
- **Concern:** Enumerating a fault in topology does not provide an oracle.
  A history write failure during a cart/order event or corrupt persisted data
  can interact with otherwise healthy commerce; none of the 19 contracts
  determines which behavior is acceptable.
- **Suggested action:** Perform bounded follow-up on corrupt/denied storage at
  event delivery. Define a contract for an unaffected commerce action or for
  recovery after storage is restored and a supported navigation occurs.
  Do not invent a guarantee of full operation under permanently unavailable
  storage. Decide explicitly which storage is essential versus optional.

### CB-2 — Wishlist/cart transfer partial failures have no property

- **Properties:** Catalog-wide; adjacent to `cart-state-converges`.
- **Scope:** Catalog-wide.
- **Evidence:** `sut-analysis.md:67-70` identifies wishlist-to-cart delegation
  and cart-to-wishlist removal callbacks and expressly declines to establish
  cross-service atomicity. The catalog's cart scenario is add/update/remove/undo
  (`properties/cart-state-converges.md`, Scenario and oracle), with no
  wishlist-side state or transfer result.
- **Concern:** Cart consistency alone cannot detect an incorrect transfer
  outcome across two surfaces: both loss and duplication may leave a perfectly
  well-formed cart. This is precisely a cross-component partial-failure area.
  The subsequently supplied `evaluation/synthesis.md`, Coverage accounting,
  already acknowledges this deferred extension; this finding confirms its
  disposition rather than claiming the omission was concealed or newly found.
- **Suggested action:** Research callback/error ordering narrowly, select the
  supported transfer semantics, and add an independent dual-surface oracle for
  success and one-sided failure. Do not prescribe backend transactionality or
  automatic compensation without evidence or an agreed synthetic contract.

### CB-3 — Store/website transitions are not identity epochs

- **Properties:** Catalog-wide; adjacent to `auth-context-current-epoch`,
  `cart-reset-fences-old-completions`, `initial-page-recovers`.
- **Scope:** Catalog-wide.
- **Evidence:** `sut-analysis.md:195-197` notes skipped store-switch coverage;
  its architecture describes store-scoped clients and its persistence table
  describes store-scoped histories. `properties/auth-context-current-epoch.md`,
  Assumptions, explicitly separates website/store changes from authentication.
  Boot recovery selects one expected store; it does not exercise switching
  while old requests complete.
- **Concern:** A wrong-store result or cached context can escape an oracle
  concerned only with authentication/cart epoch. The catalog currently leaves
  this configuration transition unassigned.
- **Suggested action:** Determine whether switching is navigation-based or
  in-document. Model two synthetic store scopes and test late old-store
  responses against the supported transition boundary. Agree fixture semantics;
  do not infer currency, pricing or merge guarantees.

### CB-4 — Form uniqueness waits for settlement without requiring settlement

- **Properties:** `checkout-form-single-live-instance`.
- **Scope:** Property-specific.
- **Evidence:** `property-catalog.md:259` evaluates safety only after all
  observed render lifetimes settle;
  `properties/checkout-form-single-live-instance.md:13-16,29-31` repeats this
  condition. The catalog's universal quiet-obligation rule applies to liveness
  entries, whereas this entry is safety.
- **Concern:** A render that never settles can avoid the uniqueness check
  indefinitely. No companion contract requires this checkout form rendering
  to become usable after dependencies recover. Confirmation liveness begins
  after a commit, and boot recovery does not require rendering checkout forms.
- **Suggested action:** Keep the quiescent ownership safety check, but create a
  bounded recovered-scenario obligation for required forms to settle and become
  usable. Register it before starting rendering; do not wait for successful
  settlement to register the obligation.

## Passes

- Primary browse/cart/identity/checkout/terminal flows have substantial
  ordering-sensitive coverage rather than backend replication inventions.
- Eleven safety, seven liveness and one meaningful reachability contract are
  balanced for this frontend. A missing assertion type is not the problem.
- Recommendations have three distinct boundaries, not three duplicate checks.
  Checkout contracts distinguish address, resource ownership, fake payment,
  commit count and confirmation identity.
- Fresh-document boot recovery and same-document enrichment retry are correctly
  separate; optional content is not confused with required commerce fragments.
- All 19 relationship slugs resolve to catalog entries and matching evidence
  files. Relationships correctly avoid unsupported dominance.
- No demand is made for deployment migrations, databases or server durability
  absent from this SUT. Restarts and clocks are explicitly gated.

## Assumptions

- The intended research scope is the storefront described by the SUT analysis,
  not solely the first small pilot. Findings may be staged after that pilot.
- Existing Cypress/Bombadil examples are useful inputs, not evidence that these
  failure classes were explored or passed.

## Open Questions

- Which uncovered workflow should follow the minimal cart/context pilot?
- Storage degradation, transfer policy and store-switch lifecycle need bounded
  discovery or an explicit scope decision before writing authoritative oracles.
- Multi-tab behavior is a separate scope decision discussed in the wildcard
  lens; this review does not assume cross-tab transaction guarantees.

## Follow-up dispositions — 2026-11-30

Reviewed only the three new evidence files and matching catalog entries, the
revised affected entries/evidence, and the updated synthesis.

- **CB-1 addressed within an explicit recovery scope.**
  `properties/history-storage-recovery.md`, Scenario and independent oracle,
  limits fault injection to optional history keys, preserves essential
  cart/config storage and the independent cart ledger, repairs only history,
  and requires usable cart state after supported fresh navigation. It does
  not quietly assume permanent storage denial is survivable.
- **CB-2 addressed for actual-commit presentation.**
  `properties/wishlist-transfer-outcome-consistency.md`, Evidence and focus,
  records the newly traced destination-add-before-source-remove sequence in
  both directions. Its scenario refreshes both surfaces and compares each
  against actual independent commits, including data-plus-errors outcomes.
  It permits legitimate one-sided state; no atomicity, compensation or
  success-alert contract is invented. Product messaging remains explicitly
  excluded rather than hidden.
- **CB-3 addressed for configured fresh-document transitions.**
  `properties/fresh-navigation-store-isolation.md`, Scenario and independent
  oracle, separates root identity from configured Store/catalog headers,
  checks the specifically cleared cart fields and B operations after B
  initialization, and tests both directions. It does not assume an old
  document's JavaScript continues executing after navigation.
- **CB-4 addressed.** The revised form entry and evidence register a
  controller-owned `quiet-forms` obligation before rendering and evaluate it
  by the recovered quiet deadline even without a success event. The original
  quiescent ownership check remains.
- **New integration findings:** None. These additions remain within existing
  recovery/cart/identity categories and do not require new topology components.
  Earlier missing-coverage findings above are historical; they are not current
  unresolved findings after these changes.
