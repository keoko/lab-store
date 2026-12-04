---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Implementability evaluation

## Summary

Fresh-context review of all 19 candidates against the deployment plan and
instrumentation inventory. Scope answer, verbatim: "Just this directory".
The documents generally distinguish missing instrumentation from existing
observations and partial Bombadil checks. They are implementation research,
not a ready hosted suite. One measurement boundary needs clarification before
implementation; rollout blockers already documented remain blockers, not new
application defects.

## Findings

### IM-1 — Server mutation settlement is not frontend mutation settlement

- **Properties:** `pdp-no-overlapping-mutations`.
- **Scope:** Property-specific.
- **Evidence:** The property describes the unresolved foreground mutation in
  `property-catalog.md:164-175`.
  `properties/pdp-no-overlapping-mutations.md:16-19,26-28` proposes backend
  request correlation and fixture-side mutation start/settle records.
  `deployment-topology.md:81-92` intentionally separates accepted operations
  from response delivery and allows network faults.
- **Concern:** A fixture can commit and finish writing a response while the
  browser is still awaiting that response or its drop-in promise. Counting only
  server-active lifetimes can miss the second click during that interval.
  Conversely, client abort does not necessarily end server processing.
  Fixture commit/start/settle records alone cannot observe the exact proposed
  frontend lifetime.
- **Suggested action:** Observe the real add/update API invocation and its
  resolve/reject/abort lifecycle in the browser, correlated to control/document
  and fixture request IDs. Count frontend-active operations there; retain the
  independent fixture ledger for request and commit evidence. Explicitly
  distinguish commit, response-send, response-receive and promise settlement.
  Do not use the button's disabled state as the measured lifetime.

## Feasibility passes

- The three containers each have a purpose: Chromium/controller runs the SUT,
  storefront serves authored content/assets, and a separate protocol fixture
  permits independent content/API network faults. No database or replicas are
  invented (`deployment-topology.md`, Components).
- Normal import-map/auto-block/section decoration remains in scope. Synthetic
  pages are acknowledged as missing, rather than inferred from the minimal
  homepage. Missing/extra authored cells remain fixture cases.
- Browser hooks are test-only observations. Served copied drop-ins remain the
  actual frontend; vendored `scripts/aem.js` is not an instrumentation target.
  There is no promise of automatic browser-JavaScript branch coverage.
- Consent snapshots, request-origin identity epochs, cart publication epochs,
  scheduled address revisions, registry references and actual rendered result
  IDs are explicitly named observation needs, not assumed public APIs.
- The fixture ledger is independent of caches/events, accounts for accepted
  writes with lost replies, and treats unavailable oracle reads as unknown
  during faults, not immediate application violations.
- The browser/controller must survive termination of test commands; the
  topology calls this out for the terminal `eventually_` phase
  (`deployment-topology.md:99-124`). Quiet time is after recovery, not an
  unconditional 30-second latency requirement.
- Origin-policy incompatibility with the current runner is explicitly recorded
  (`deployment-topology.md:165-178`). New isolated-only policy/actions are
  required; existing sandbox guards must remain intact.
- Fake card support and ambiguous-order retries are not silently assumed
  present in the offline, one-shot harness.

## Open-question and provenance audit

All five existing top-level artifacts have the requested baseline/date/path and
empty external-reference frontmatter. Each explicitly records or inherits the
verbatim scope answer. Per-property files correctly inherit catalog provenance.

The three property-specific human-input questions match between catalog and
evidence:

| Property | Question | Investigation-log result |
|---|---|---|
| `checkout-form-single-live-instance` | Supported physical/virtual round trip | Render/remove branches and scoped tests examined; no supported-lifecycle contract found. Ordinary concurrent rendering remains separable. |
| `payment-before-order` | Real token-reuse/epoch policy | Client ordering, dynamic auth and tests examined; provider lifetime absent. Strict fake-card contract does not need the answer. |
| `single-order-per-intent` | Retry/cart-consumption contract after lost acknowledgement | Client mutation and one-shot harness examined; server semantics absent. Implementation remains gated. |

All other property Open Questions sections say none within their explicit
synthetic preconditions. No unresolved evidence-file question is hidden from
the catalog. Global runtime, protocol-model and authored-fixture questions are
properly global. There are no unsupported partial-status tags.

The existing assertion inventory says hosted assertions are missing, while
local cache/badge/completion checks are partial. Per-property descriptions
respect that distinction. Proposed IDs do not duplicate existing SDK calls.

## Assumptions

- No tests, services, browser sessions or remote APIs were used by this review.
- Only the narrow placeholder failure branch and already-cited payment
  placement branch were directly inspected; all other source claims were
  evaluated from the generated evidence, not re-audited across the repository.
- Commit provenance identifies a tracked baseline, not a clean/reproducible
  snapshot of the untracked harness. The artifacts clearly acknowledge this.

## Open Questions

- Supported Linux Chromium/controller combination, SDK/fallback reporting and
  exact image digests still require an implementation feasibility pilot.
- Observation hooks must be shown not to replace the production decisions they
  measure. This has not been verified by an executable prototype.
- The form-settlement obligation from the coverage lens and placeholder error
  oracle from the fit lens should be resolved before implementing those checks.
- Reproducible packaging must explicitly include the preserved untracked
  harness rather than assuming a checkout at the recorded commit contains it.

## Follow-up disposition — 2026-11-30

Bounded review of the revised affected catalog entries/evidence, three new
evidence files/entries and author synthesis; no source re-trace or runtime
validation.

- **IM-1 addressed at contract level.**
  `properties/pdp-no-overlapping-mutations.md`, Scenario and oracle /
  Instrumentation and coverage, now observes actual browser API invocation
  through promise resolve/reject and explicitly separates that lifetime from
  fixture commit, response-send and response-receive. The catalog matches.
  An abort is not incorrectly equated with cancellation of server work.
- The form's new controller-owned obligation is registered before rendering,
  so a missing success event no longer prevents deadline evaluation.
- New history faults are key-scoped, not broad localStorage/config failures.
  Recovery preserves cart identity and independent fixture state. The new
  wishlist contract follows the supplied source-backed sequential transfer
  trace, not an invented parallel-leg schedule. Store isolation requires
  explicit two-root configuration, not an assumed existing selector widget.
- All three new evidence Open Questions sections match their catalog's bounded
  scope. They do not add unbacked human-input tags. Original three gated
  extensions remain visibly unresolved.
- **New integration findings:** None identified. This confirms research
  implementability, not implemented hooks, a passing test, or a runnable image.
  Existing runtime/reporting, packaging and independent-oracle gates remain.
