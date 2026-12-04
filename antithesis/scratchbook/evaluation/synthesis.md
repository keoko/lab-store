---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Portfolio evaluation synthesis

## Summary

Scope answer, verbatim: "Just this directory".

The research produced 22 candidate contracts with individual evidence files,
12 safety / 9 liveness / 1 reachability. This is a **research handoff**, not a
packaged test environment or a report of hosted test success.

The portfolio combines source investigation with a fresh-context evaluation.
Detailed lens evidence belongs in `antithesis-fit.md`, `coverage-balance.md`,
`implementability.md`, and `wildcard.md`. The author is responsible for
categorization and final changes; the reviewer evaluates but does not silently
rewrite contracts.

## Discovery refinements already applied

| Category | Finding | Action |
|---|---|---|
| Refinement | The existing Bombadil formulas could be mistaken for hosted SDK assertions. | Separate inventory, identify missing hosted reporting, and label partial checker reuse per property. |
| Refinement | A session-level `Sometimes` success can hide later failed operations. | Require distinct per-scenario terminal `Always` obligation checks for every liveness entry. |
| Refinement | `loaded` block status can survive a caught decorator error. | Require functional DOM/fixture observations; no changes to vendored `scripts/aem.js`. |
| Refinement | Existing readiness/badge/order formulas allow navigation, disappearance, or server error to satisfy weak conditions. | Record exact semantics and strengthen the proposed independent convergence/confirmation contracts. |
| Refinement | Initial duplicate-order/payment candidates were scored as backend P0 guarantees. | Use P1 scoped frontend/model contracts, fake payment only, and explicit protocol-policy gates. |
| Refinement | Existing mutation runner does not accept a local isolated service merely because config changes. | Document hardcoded sandbox/hostname checks and require explicit isolated-mode policy without weakening live guards. |
| Refinement | A terminal `eventually_` command kills running drivers. | Require an entrypoint-owned browser/controller/ledger that survives driver-command termination. |
| Gap | Local cart cache consistency alone cannot detect a well-formed stale identity or missing required UI. | Add `cart-state-converges`, `auth-context-current-epoch`, and `cart-reset-fences-old-completions`, with independent ledger/epoch observations. |
| Gap | Duplicate-order exploration could avoid the accepted-but-unacknowledged case entirely. | Add `ambiguous-order-outcome-reached` as a correlated outcome marker, not a safety assertion. |

These are synthesis decisions made from the research threads, not claims that
the application was changed to satisfy the contracts.

## Fresh-context findings and actions

| Category | Reviewer finding | Action / disposition |
|---|---|---|
| Refinement | AF-1: failed placeholder resources intentionally resolve with empty degradation, so a resolved promise cannot imply full labels. | Applied outcome-aware successful-resource/fallback modeling. The active-fetch bound remains unconditional; healthy retry must return full labels. |
| Refinement | IM-1: server commit/response-send time is not the lifetime of a pending browser API promise. | Applied browser invocation/resolve/reject observations to the PDP contract and topology; retain independent fixture commit evidence. |
| Refinement | CB-4: a form render that never settles could avoid a post-settlement uniqueness check. | Register `checkout-form-single-live-instance:quiet-forms` before rendering and evaluate by the recovered quiet deadline even without success events. |
| Gap | CB-1: optional-history storage failures were listed as faults without a recovery oracle. | Added `history-storage-recovery` with key-scoped faults and supported restored-storage/fresh-navigation recovery; no permanent essential-storage guarantee. |
| Gap | CB-2: cart consistency did not observe both sides of a partial wishlist transfer. | Traced actual destination-add/source-remove callback order; added `wishlist-transfer-outcome-consistency` against independently committed state after successful refreshes. Atomicity and compensation remain excluded. |
| Gap | CB-3: authentication epochs do not detect wrong-store context. | Added `fresh-navigation-store-isolation` for explicitly configured same-origin roots and fresh documents; root paths and commerce header values remain separate. |
| Bias | WC-1: shared-profile tabs have shared persistence but independent event/module state, unlike isolated contexts. | Explicitly restrict the initial pilot to one tab/document at a time; defer multi-tab support/propagation contracts rather than invent instantaneous cross-tab logout guarantees. |

The three added contracts fit the existing boot/recovery, cart and identity
categories and use the same three-container topology. A bounded follow-up
evaluation confirmed their integration and the applied refinements: all seven
original findings are addressed at the research-contract level, with no new
integration issue identified. Dated dispositions are appended to all four lens
files. Human-input
questions remain the three explicit property extensions plus global runtime
and session-support decisions, not the now-filled observation gaps.

## Coverage accounting

Discovery considered integrity, concurrency, recovery, protocol, resources,
boundaries, coordination, lifecycle, replay, compatibility and wildcard angles:

- Integrity/identity: cart epochs, cross-surface quantities, addresses and fake
  order correlation.
- Concurrency/lifecycle/recovery: debounce, first render, reset, fresh navigation,
  panel load and terminal confirmation.
- Protocol/boundaries: construction-time consent, auth context, fake payment and
  explicit isolated endpoint policy.
- Resources/replay: per-block single-flight, shared placeholder fetches,
  repeated input, helper retry and ambiguous order outcomes.
- Distributed coordination: no consensus/replication backend exists in scope;
  frontend-to-fixture message order is tested instead.
- Version compatibility: served copied assets/import-map packaging is a setup
  gate. No unsupported multi-version backend guarantee was invented.
- Wildcard: browser code is the actual SUT; static-server coverage is not browser
  coverage. Cart reset and terminal confirmation must be correlated to an order,
  not treated as unrelated DOM snapshots.

Wishlist transfer atomicity/compensation, seller-assisted flows, real
pricing/tax/promotion correctness, true payment settlement and multi-tab session
propagation/history atomicity are not claimed covered. Both surfaces of a
partial transfer are now observed, but its product success-label policy is not
inferred. Backend financial guarantees require evidence not in scope.
A 22-entry catalog is not proof of exhaustive feature coverage.

The planned reporting surface is 32 logical assertion IDs: 22 base contract
IDs, nine liveness quiet-obligation IDs, and the form-settlement obligation.
These are planned declarations/checker identities, not 32 implemented SDK calls.

## Biases and owner decisions

| Category | Evidence | Judgment needed / disposition |
|---|---|---|
| Bias | Consulted platform JavaScript docs explicitly exclude browser automatic coverage instrumentation; the application runs in Chromium, not the static server. | Decide whether hosted fault exploration adds enough value over the existing local Bombadil path. Recommend a small feasibility pilot, not immediate full rollout. |
| Bias | Real Commerce/payment backends are absent; canned fixtures could make contracts tautological. | Agree independent fixture semantics before order-retry/payment work; do not credit fixture-enforced uniqueness as frontend correctness. |
| Bias | Existing local authored homepage contains only a heading, and current harness has live-sandbox assumptions. | Supply versioned synthetic commerce content and an isolated runner mode before accepting end-to-end feasibility. |

These decisions remain visible rather than being resolved by inventing product
or tenant guarantees. Property-specific human-input questions and investigation
logs are in `single-order-per-intent`, `payment-before-order`, and
`checkout-form-single-live-instance`.

## Validation and limits

- Two isolated Node VM probes confirmed helper-level behavior: rejected index
  promise reuse and retention of `q=old` when applying an empty search phrase.
  Their exact observations are recorded in the corresponding evidence files.
- Expanded mechanical checks found 22 catalog IDs and 22 evidence files, no
  missing or orphan evidence links, required provenance/section headings, and
  121 valid source-citation locations. This includes all three gap-fill additions.
- No browser/Commerce/hosted workload was executed. The documented
  `npm run test:bombadil:checks` command includes browser execution and generated
  fixtures; it was not run as if it were a pure read-only unit check.
- Existing user modifications were preserved. Research creates only Markdown
  under `antithesis/scratchbook/`; no product fix, new dependency or container
  implementation is part of this pass.

## Assumptions

The quoted scope is the sole source-scope instruction. Platform documentation
consulted through the required skill tooling grounds SDK/scheduling semantics,
not facts about external Commerce implementations.

## Open Questions

- Fresh-context evaluation and its bounded integration follow-up are complete;
  that does not establish runtime behavior of the proposed test environment.
- Hosted browser compatibility and tenant/runtime support are not demonstrated.
- Owner decisions in the bias table and the three gated property extensions
  remain unresolved research outcomes, not concealed implementation promises.
