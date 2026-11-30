---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Antithesis-fit evaluation

## Summary

Fresh-context review of all 19 property evidence files and all five existing
top-level artifacts. Scope answer, verbatim: "Just this directory".
These are proposed frontend contracts, not an implemented hosted suite.
The timing/ordering portfolio is broadly appropriate, with one concrete
failure-path oracle correction and an explicit deterministic-first boundary.

## Findings

### AF-1 — Error completion must not imply successful placeholder labels

- **Properties:** `placeholder-single-flight`.
- **Scope:** Property-specific.
- **Evidence:** `property-catalog.md:98-101` unconditionally combines single-flight
  with `completedCallHasExpectedLabels`. Its evidence file
  `properties/placeholder-single-flight.md:12-17` both requires each completed
  caller's synthetic labels and injects rejection before retry.
  A narrow contradiction check of `scripts/commerce.js:458-482` confirms that
  HTTP failure and fetch rejection resolve the resource helper with `{}` after
  logging; they do not imply successful labels.
- **Concern:** Under the proposed wording, an intentional dependency failure
  can fail the safety checker even when deduplication and documented degradation
  work correctly. A resolved helper call is not a successful resource fetch.
- **Suggested action:** Keep the unconditional active-fetch bound. Define
  expected caller output from the resources that actually succeeded, including
  any fallback; require full labels only with the appropriate successful-resource
  preconditions. Check successful explicit retry separately after recovery.
  Do not simply exclude every empty result, which would mask healthy failures.

## Portfolio passes

| Properties | Fit and semantic result |
|---|---|
| `consent-context-exclusion`, `auth-context-current-epoch`, `cart-reset-fences-old-completions` | Valuable construction/publication boundaries across asynchronous identity changes; safety is appropriate. Consent is not misrepresented as cancellation of old traffic. |
| `recommendation-context-converges`, `recommendation-single-flight` | Initial-mount ordering and ownership are complementary; convergence prevents a drop-all-reloads implementation from passing the portfolio. |
| `navigation-panel-intent`, `pdp-no-overlapping-mutations`, `search-intent-converges` | Pending user intent, mutable actionability and reversed responses provide meaningful state exploration rather than fixed-input-only tests. |
| `placeholder-single-flight`, `optional-fragment-isolation`, `initial-page-recovers` | Concurrent initialization and delayed detached-content insertion are useful integration targets. Placeholder error semantics need AF-1. Fresh navigation and functional controls correctly constrain boot recovery. |
| `cart-state-converges`, `addresses-settled-before-submit`, `checkout-form-single-live-instance` | Independent settled state, scheduled address work and concurrent render ownership address distinct interleavings. Form settlement completeness is discussed in the coverage lens. |
| `payment-before-order`, `single-order-per-intent`, `confirmation-survives-cart-reset`, `ambiguous-order-outcome-reached` | Fake-payment epochs, ambiguous acceptance and terminal cleanup are useful partial-failure targets. Backend policy is visibly gated, and reachability is not confused with correctness. |
| `index-retry-recovers` | The documented two-call rejection case is deterministic regression territory first. The catalog explicitly says so; broader hosted combinations should not precede fixing that minimal case. |

`search-intent-converges` likewise separates its deterministic empty-query
observation from the unproven response-ordering hypothesis
(`properties/search-intent-converges.md`, Confirmed narrow reproduction).
No reprioritization is needed merely because the deterministic counterexamples
are easier to reproduce than the race hypotheses.

## Assertion semantics and IDs

- The catalog has 11 safety, seven liveness and one reachability property.
  All 19 base IDs are distinct descriptive kebab-case slugs.
- `property-catalog.md:25-36` correctly limits `Sometimes` to a session-level
  semantic witness and additionally defines seven distinct
  `<slug>:quiet-obligations` safety IDs for per-scenario obligations. An earlier
  witness must not discharge a later scenario. This avoids treating Sometimes
  as universal per-operation liveness.
- The planned total is therefore 26 logical assertion IDs, not 19 SDK calls.
  Actual declarations, evaluation coverage and one checker location per ID
  remain implementation work, explicitly acknowledged in the artifacts.
- The reachability target is a correlated accepted-commit/failed-acknowledgement
  outcome, not `Sometimes(true)` or generic line entry.
- Test observation hooks and controller replay anchors are proposed without
  promising unsupported automatic browser-JavaScript coverage.

## Assumptions

- Platform facts already recorded in the artifacts are accepted as supplied;
  no platform documentation or remote source was fetched.
- A healthy quiet deadline is an initial harness budget, not a production SLO.
- No assertion is expected to prove correctness of an absent Commerce server.

## Open Questions

- Whether hosted browser execution yields sufficient additional signal remains
  a feasibility-pilot decision, not a claim established by these documents.
- Exact runtime/reporting availability and protocol policy remain the visible
  catalog/topology questions; this review did not execute workloads.

## Follow-up disposition — 2026-11-30

Bounded integration review only: read the revised placeholder, PDP and form
entries/evidence, three new contracts/evidence, catalog scope/semantics and the
updated author synthesis. No full discovery or source review was repeated.

- **AF-1 addressed.** `property-catalog.md`, `placeholder-single-flight`, now
  uses `completedCallMatchesResourceOutcomes`; its evidence, Scenario and oracle,
  permits empty degradation only when actual failed-resource/fallback outcomes
  justify it. Healthy retry still requires full fixture labels, and the
  active-fetch bound remains unconditional. This resolves the original
  false-positive concern without exempting healthy empty-output defects.
- The new `history-storage-recovery` and
  `wishlist-transfer-outcome-consistency` entries use meaningful progress
  witnesses plus the existing per-scenario quiet-obligation rule.
  `fresh-navigation-store-isolation` is a conditional post-initialization safety
  contract, not an unsupported hot-switch or old-document-execution claim.
- The revised inventory is **22 base IDs + nine liveness quiet-obligation IDs +
  one `checkout-form-single-live-instance:quiet-forms` ID = 32 logical IDs**.
  The new names and explicit form obligation do not collide with existing IDs.
  Twelve safety / nine liveness / one reachability counts are consistent with
  the additions. The earlier 19/26 counts above describe the initial review.
- **New integration findings:** None identified in the bounded material.
  Hosted value/runtime support and actual reporting remain unverified gates.
