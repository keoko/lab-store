---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Property catalog

## Summary

Scope answer, verbatim: "Just this directory".

The catalog contains **22 proposed test contracts**, not verified application guarantees.
Evidence includes the dirty working tree described in `sut-analysis.md`.
Hosted SDK assertions are missing throughout; some checkers are partially
implemented in the existing Bombadil harness. Assertion names below are proposed
unique messages/IDs, not existing calls.

P1 means high-value frontend integration behavior; P2 means supporting or
deterministic regression coverage. There are no P0 backend guarantees: the
backend is not in this repository. High confidence means a concrete source
mechanism supports the test, not that the implementation passes.

For liveness, `Sometimes(condition)` is a **session-level progress witness**,
not proof that every operation completes. The workload must also register a
distinct `Always` check named `<slug>:quiet-obligations` at the end of each
bounded quiet scenario, checking that every obligation issued in that scenario
resolved correctly. Use a single logical checker location per ID. Pending work
during active faults is not a failure; unresolved work after the documented
healthy quiet deadline is. This convention applies to all liveness entries.

Default pilot quiet deadline: 30 seconds after dependencies report healthy,
with no new user operations. It is an initial harness budget, not a production
SLO. Calibrate with the selected runtime. A hanging request must be explicitly
aborted/failed by the fixture when a scenario calls for an error response.
No property assumes an unbounded partition heals by itself.

**Visible implementation gates:** `single-order-per-intent` requires an agreed
backend/retry model. The type-transition extension of
`checkout-form-single-live-instance` requires a supported-lifecycle decision.
`payment-before-order` is a fake-card extension, not supported by the current
offline-only order action; real provider token reuse remains unresolved.
Their evidence files record the investigations behind these questions.

## Personalization and asynchronous context

### consent-context-exclusion - Personal inputs require consent at construction

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | Each recommendation request constructed while consent is false omits histories, cart SKUs and shopper-derived price, while permitting authored context and contextual SKU. |
| **Invariant** | `Always(fieldsMatchConsentAtConstruction)`, ID `consent-context-exclusion`. Compare the captured request context and explicit consent generation; every constructed request must satisfy the boundary. |
| **Antithesis Angle** | Deliver acceptance/denial around debounce expiry, mount resolution and late block decoration. Do not reinterpret this as cancellation of an already-issued request. |
| **Why It Matters** | The documented recommendation boundary must survive timing changes without incorrectly prohibiting the separately documented pre-consent local history writes. |
| **Evidence / instrumentation** | [Evidence](properties/consent-context-exclusion.md). Missing hosted assertion; observe context construction at block lines 214-219 or a test-only provider wrapper. |

**Open Questions:** None within this construction-time contract.

### recommendation-context-converges - Delayed initial render catches up

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | A recommendation mount delayed across a meaningful context change can settle to the latest eligible context after a healthy quiet period. |
| **Invariant** | `Sometimes(initialMountWasDelayed && renderedGeneration === targetGeneration && listReady)`, ID `recommendation-context-converges`; also apply the catalog's per-scenario quiet-obligation checker. This is progress toward a semantic state, not line coverage. |
| **Antithesis Angle** | Hold the first mount, change cart/context/consent before it returns, then release responses in controlled order. |
| **Why It Matters** | A completed old render must not be mistaken for successful convergence to the shopper's current context. |
| **Evidence / instrumentation** | [Evidence](properties/recommendation-context-converges.md). Missing generation/ready observations; instrument the test provider, not the vendored framework. |

**Open Questions:** None for a valid synthetic recommendation unit and explicit context generations.

### recommendation-single-flight - Per-block renders never overlap

| | |
|---|---|
| **Priority / confidence** | P2 / high |
| **Type** | Safety |
| **Property** | A recommendation block has at most one unresolved ProductList render despite repeated context and consent notifications. |
| **Invariant** | `Always(activeRendersForBlock <= 1)`, ID `recommendation-single-flight`; check at provider render start/settle, including rejection. |
| **Antithesis Angle** | Burst retained events and debounce triggers while mounting and rejecting requests; combine with context convergence so dropping all reloads cannot pass the portfolio. |
| **Why It Matters** | Avoids overlapping mounts and amplification without assuming a single request globally across independent blocks. |
| **Evidence / instrumentation** | [Evidence](properties/recommendation-single-flight.md). Missing hosted checker; `isLoading` is existing implementation, not an assertion. |

**Open Questions:** None for the per-block render boundary.

## Shared initialization and cached content

### placeholder-single-flight - Shared localization fetches are deduplicated

| | |
|---|---|
| **Priority / confidence** | P2 / high |
| **Type** | Safety |
| **Property** | Concurrent same-document callers for the same resolved placeholder resource have at most one unresolved network fetch and receive the expected resource values. |
| **Invariant** | `Always(activeFetchesByResolvedUrl <= 1 && completedCallMatchesResourceOutcomes)`, ID `placeholder-single-flight`; count real request lifetimes, not promises returned by the async wrapper. The output model merges successful resources/fallbacks and permits intentional empty degradation only when those outcomes justify it. |
| **Antithesis Angle** | Overlap drop-in initialization with fragment decoration, fail a shared fetch, then retry after settlement. Require full fixture labels on the healthy retry; never blanket-exempt empty output. |
| **Why It Matters** | Localization loading is a startup dependency shared across independently loaded components. |
| **Evidence / instrumentation** | [Evidence](properties/placeholder-single-flight.md). Missing assertion; fixture HTTP log plus caller-result bridge can observe the oracle. |

**Open Questions:** None within one fixed root/fallback configuration; cross-root hot reconfiguration is excluded.

### index-retry-recovers - Rejected enrichment fetches do not poison later calls

| | |
|---|---|
| **Priority / confidence** | P2 / high; helper-level failure reproduced |
| **Type** | Liveness |
| **Property** | After an enrichment-index fetch rejects, a later explicit same-document call can fetch successfully once the fixture is healthy. |
| **Invariant** | `Sometimes(firstAttemptRejected && laterCallSucceeded && indexMatchesFixture)`, ID `index-retry-recovers`; enforce the quiet-obligation checker for each explicit retry scenario. |
| **Antithesis Angle** | Reject the cached promise before another enrichment consumer calls the helper. The known minimal failure should first be kept as a deterministic regression case. |
| **Why It Matters** | The current helper retains a rejected promise; the research probe observed one fetch for two calls. This property is expected to expose that behavior, not pass today. |
| **Evidence / instrumentation** | [Evidence](properties/index-retry-recovers.md). Missing checker; direct helper bridge needed because an enrichment wrapper removes itself on completion. |

**Open Questions:** None for explicit helper retry; automatic reappearance of a removed enrichment block is not required.

### initial-page-recovers - Fresh navigation works after configuration recovery

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | After an initial configuration failure, a fresh navigation with writable storage and recovered fixtures can reach usable commerce UI. |
| **Invariant** | `Sometimes(failedBootObserved && freshDocument && commerceControlsUsable && expectedStore)`, ID `initial-page-recovers`; apply quiet-obligation checks to each recovery navigation. |
| **Antithesis Angle** | Fail/interrupt configuration during eager load, then restore it and navigate into a fresh document. |
| **Why It Matters** | Prevents a framework `loaded` marker or a detached old main element from being mistaken for a usable recovered storefront. |
| **Evidence / instrumentation** | [Evidence](properties/initial-page-recovers.md). Missing checker; inspect functional controls and successful fixture requests, not only block status. |

**Open Questions:** None under writable-storage and fresh-navigation preconditions; same-document automatic retry is not claimed.

### optional-fragment-isolation - Optional content failure stays local

| | |
|---|---|
| **Priority / confidence** | P2 / medium |
| **Type** | Safety |
| **Property** | Failure of an optional, non-commerce fragment never removes or changes the identity of an unrelated already-mounted cart control. |
| **Invariant** | `Always(unrelatedCartControlStillConnected && controlIdentityUnchanged)`, ID `optional-fragment-isolation`, beginning only after that control mounted. |
| **Antithesis Angle** | Delay auto-fragment insertion across section loading, then return missing or malformed optional content while the cart emits updates. |
| **Why It Matters** | Detached-main decoration and asynchronous replacement can interact with the live page; optional content should not damage unrelated functionality. |
| **Evidence / instrumentation** | [Evidence](properties/optional-fragment-isolation.md). Missing checker; DOM identity plus continued cart interaction, with a fixture deliberately outside the cart's authored subtree. |

**Open Questions:** None for explicitly optional synthetic content; required commerce fragments are excluded.

## User intent and foreground operations

### navigation-panel-intent - Lazy panel settles to the last explicit toggle

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | After a lazy mini-cart load resolves, its visibility and `aria-expanded` settle to the last explicit open/close intent. |
| **Invariant** | `Sometimes(loadWasDelayed && shown === lastIntent && expanded === shown && !busy)`, ID `navigation-panel-intent`; quiet-obligation checks enforce the final state for each sequence. |
| **Antithesis Angle** | Open, close, reopen while fragment loading is unresolved; vary response delay and repeat after a failed first load. |
| **Why It Matters** | Pending DOM toggles and caller-level accessibility updates occur at different asynchronous points. |
| **Evidence / instrumentation** | [Evidence](properties/navigation-panel-intent.md). Missing hosted checker; observe real DOM and test input log rather than only internal flags. |

**Open Questions:** None for a fragment that succeeds during the final recovery attempt.

### pdp-no-overlapping-mutations - Pending add/update remains single-flight

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | One product-detail control cannot issue a second add/update mutation while its preceding mutation remains unresolved. |
| **Invariant** | `Always(activeBrowserApiInvocationsForControl <= 1)`, ID `pdp-no-overlapping-mutations`; measure actual API invocation-to-promise-settlement in the browser, not server commit/response-send time. Retain a separate operation log so two legitimate sequential adds are not treated as duplicates. |
| **Antithesis Angle** | Delay the first response, emit product validity/data changes, then attempt a second real click. |
| **Why It Matters** | The click handler disables the button, but data/validity listeners also write its disabled state during the request. |
| **Evidence / instrumentation** | [Evidence](properties/pdp-no-overlapping-mutations.md). Missing hosted assertion; use browser API start/resolve/reject observations with document/control IDs, correlated to independent fixture request/commit records. |

**Open Questions:** None for a single control and a pending mutation; backend exactly-once behavior is excluded.

### search-intent-converges - Search URL and results represent the final intent

| | |
|---|---|
| **Priority / confidence** | P1 / medium; empty-query helper failure reproduced |
| **Type** | Liveness |
| **Property** | After search input stops and responses settle, rendered result generation and parsed URL describe the final accepted search intent, including clearing a phrase. |
| **Invariant** | `Sometimes(reorderedResponsesObserved && resultGeneration === target && parsedUrlMatchesTarget)`, ID `search-intent-converges`; quiet-obligation checks cover every issued scenario. |
| **Antithesis Angle** | Issue A then B, return responses in reverse order, and clear the query before a reload/back-forward round trip. |
| **Why It Matters** | The wrapper updates the URL on `search/result`; a source-level probe separately confirms an empty phrase leaves an old `q` parameter. |
| **Evidence / instrumentation** | [Evidence](properties/search-intent-converges.md). Missing request-generation/result oracle; fixture results carry synthetic correlation data. |

**Open Questions:** None for fixture-defined accepted intents; the absent service's own ranking guarantees are excluded.

### history-storage-recovery - Optional history failure does not poison recovery

| | |
|---|---|
| **Priority / confidence** | P2 / high |
| **Type** | Liveness |
| **Property** | After a corrupt/denied optional history operation, restoring history access and fresh navigation with valid history permits the same synthetic session's acknowledged cart state to become usable again. |
| **Invariant** | `Sometimes(historyFaultObserved && recoveryDocument && usableCartMatchesLedger)`, ID `history-storage-recovery`; quiet-obligation checks cover every recovery attempt and required surface presence. |
| **Antithesis Angle** | Corrupt a store history key or throw only on history-key storage access during product/cart/order-event delivery, then restore access, repair only those history keys and navigate. |
| **Why It Matters** | History writers parse/write without local catch protection, and reader cleanup can itself fail when storage is denied; optional history errors must not be mistaken for loss of an independently acknowledged cart. |
| **Evidence / instrumentation** | [Evidence](properties/history-storage-recovery.md). Missing key-scoped storage-fault hook and independent recovery checker. |

**Open Questions:** None under key-scoped optional-history faults and restored storage; operation under permanent essential-storage denial is not claimed.

## Cart and identity transitions

### auth-context-current-epoch - Late identity work cannot replace current context

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | A customer-group lookup begun for an old authentication epoch cannot publish the current epoch's pricing/header context. |
| **Invariant** | `Always(publishedContextEpoch === currentIdentityEpoch)`, ID `auth-context-current-epoch`; record request-origin epoch independently of the token getter at publication time. |
| **Antithesis Angle** | Delay A's customer-group lookup, log out or switch to B, resolve B, then release A and subsequent hashing work. |
| **Why It Matters** | Current UI and outgoing pricing context must not regress to a previous shopper merely because an older async task finishes late. |
| **Evidence / instrumentation** | [Evidence](properties/auth-context-current-epoch.md). Missing epoch/header bridge; existing context events are not assertions. |

**Open Questions:** None for rejecting publications from a superseded identity epoch; backend authorization enforcement is outside scope.

### cart-reset-fences-old-completions - Reset is a cart publication boundary

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | Cart operations started before reset/logout cannot repopulate current cookie/cache/cart events with the superseded cart after that boundary. |
| **Invariant** | `Always(appliedCartPublicationEpoch === currentCartEpoch)`, ID `cart-reset-fences-old-completions`; test only superseded operations, not legitimate post-login guest-cart merge. |
| **Antithesis Angle** | Hold fetch/merge/update, reset the cart or log out, then release the old completion while a new epoch initializes. |
| **Why It Matters** | The wrapper persists event cart IDs, making stale publication capable of contaminating later requests as well as visible state. |
| **Evidence / instrumentation** | [Evidence](properties/cart-reset-fences-old-completions.md). Missing request/publication epochs; cookie/cache/event observations already exist. |

**Open Questions:** None for deliberately superseded fixture epochs; same-epoch merge semantics are excluded.

### cart-state-converges - Settled cart surfaces match independent state

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | After acknowledged modeled cart operations and a healthy quiet period, required cart/cache/badge surfaces agree with the fixture's current cart identity, UIDs and quantities. |
| **Invariant** | `Sometimes(mutationsCompleted && allRequiredCartSurfacesMatchLedger)`, ID `cart-state-converges`; also enforce per-scenario quiet obligations, including required surface presence and quantity sums. |
| **Antithesis Angle** | Interleave add/update/remove/undo, delay replies and navigate while retaining the same synthetic session. |
| **Why It Matters** | Current Bombadil checks allow null cache or disappearing badge and compare local state rather than an independent commit oracle. |
| **Evidence / instrumentation** | [Evidence](properties/cart-state-converges.md). Partially present as Bombadil cache/badge formulas; authoritative cross-surface checker is missing. |

**Open Questions:** None for quantities/identity under the fixed fixture contract; real pricing, promotion and merge policy are not asserted.

### wishlist-transfer-outcome-consistency - Partial transfers remain observable

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | After a cart/wishlist transfer with independently recorded one-sided outcomes, successful refreshes let both rendered surfaces converge to their respective actual fixture commits. |
| **Invariant** | `Sometimes(oneSidedOutcomeObserved && cartMatchesCommits && wishlistMatchesCommits)`, ID `wishlist-transfer-outcome-consistency`; per-scenario quiet obligations require both surfaces to be present and correctly refreshed. |
| **Antithesis Angle** | Delay/reject one transfer leg or return data plus application errors, then explicitly refresh both surfaces during a healthy quiet period. |
| **Why It Matters** | A callback rejection does not prove that no state changed. The contract detects stale presentation without inventing atomic transfer, rollback or automatic compensation. |
| **Evidence / instrumentation** | [Evidence](properties/wishlist-transfer-outcome-consistency.md). Missing dual-surface oracle and callback/commit correlation; cart events alone are insufficient. |

**Open Questions:** None for actual-commit presentation after explicit successful refreshes; transfer-success labels and compensation policy are excluded.

### fresh-navigation-store-isolation - New root starts with its own store context

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | After fresh same-tab navigation from configured root A to configured root B and B initialization, B requests/cache use B's store context rather than A's cleared cart identity. |
| **Invariant** | `Always(rootCookieMatchesB && clearedLocationsContainNoACart && outgoingStoreContextMatchesB)`, ID `fresh-navigation-store-isolation`, beginning after B initialization; root paths and header values are modeled separately. |
| **Antithesis Angle** | Populate A cart caches, hold A requests, navigate to B, vary configuration/API delays and return traffic; observe whether any A state is applied in the new document. |
| **Why It Matters** | Store scope is not authentication scope. Startup clears specific cart locations by root comparison, while outgoing headers carry separately configured commerce context. |
| **Evidence / instrumentation** | [Evidence](properties/fresh-navigation-store-isolation.md). Missing root/header/cache transition oracle; existing store-switch Cypress coverage is skipped. |

**Open Questions:** None under explicit two-root configuration and fresh-document navigation; same-document store switching is not claimed.

## Checkout, fake payment and terminal state

### addresses-settled-before-submit - Order input uses the latest valid address

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | A placement request cannot use an older address revision while a newer valid edit remains scheduled or in flight. |
| **Invariant** | `Always(submittedAddressRevision === latestValidAddressRevision && noNewerAddressWork)`, ID `addresses-settled-before-submit`, evaluated at placement dispatch. |
| **Antithesis Angle** | Stagger shipping/billing debounce timers, complete the first mutation before the second timer fires, then click submit in that gap. |
| **Why It Matters** | A busy flag that counts only dispatched requests can miss scheduled work and permit delivery to an obsolete address. |
| **Evidence / instrumentation** | [Evidence](properties/addresses-settled-before-submit.md). Missing scheduled-plus-in-flight revision bridge; valid input events alone do not prove settlement. |

**Open Questions:** None for complete valid edits and fake-order snapshots; incomplete invalid edits are excluded.

### checkout-form-single-live-instance - Settled forms have one live owner

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Safety |
| **Property** | After checkout rendering settles, each address form required by the accepted cart snapshot has exactly one connected DOM instance and a matching live registry reference. |
| **Invariant** | `Always(requiredFormsHaveOneConnectedOwner)`, ID `checkout-form-single-live-instance`, after rendering settles. Before rendering begins, register a separate `Always` obligation, ID `checkout-form-single-live-instance:quiet-forms`, that all required renders settle and controls become usable by the healthy quiet deadline even if no success event occurs. |
| **Antithesis Angle** | Overlap checkout updates during initial rendering; optionally change physical/virtual cart type if that lifecycle is supported. |
| **Why It Matters** | Registry assignment occurs after awaited rendering, while wrapper removal can bypass registry-aware cleanup. |
| **Evidence / instrumentation** | [Evidence](properties/checkout-form-single-live-instance.md). Missing render/registry observations; existing input requery is not a uniqueness check. |

**Open Questions:**

- Is physical-to-virtual-to-physical transition supported without navigation? `(needs human input)`

### payment-before-order - Fake card prerequisite belongs to the submitted epoch

| | |
|---|---|
| **Priority / confidence** | P1 / high; fake-card extension only |
| **Type** | Safety |
| **Property** | In the explicit fake-card fixture contract, card-selected placement requires successful card submission for the same cart/identity/selection epoch; invalid, missing or rejected card submission produces no order request. |
| **Invariant** | `Always(cardSelectedImpliesMatchingSuccessfulSubmission)`, ID `payment-before-order`; check each order request against the independent fake-payment ledger. |
| **Antithesis Angle** | Reject or delay fake card submission, change identity/cart/selection while awaiting it, then release. |
| **Why It Matters** | The wrapper awaits payment before placement, but a successful old payment response must not be interpreted using a different modeled checkout epoch. |
| **Evidence / instrumentation** | [Evidence](properties/payment-before-order.md). Missing fake-card action/provider and epoch oracle; the current Bombadil order action allows offline payment only. |

**Open Questions:**

- What real provider token reuse/epoch policy should replace the strict fake-card model in a later integration test? `(needs human input)`

### single-order-per-intent - One modeled purchase intent has at most one commit

| | |
|---|---|
| **Priority / confidence** | P1 / medium; protocol-policy gate before implementation |
| **Type** | Safety |
| **Property** | Under an agreed synthetic cart-consumption/retry contract, overlapping submits and retries for one purchase intent never create two committed fake orders. |
| **Invariant** | `Always(committedOrdersForIntent <= 1)`, ID `single-order-per-intent`; count independent fixture commits, not frontend `order/placed` events or HTTP requests. |
| **Antithesis Angle** | Overlap submit clicks and suppress a response after commit, then exercise the agreed retry/reconciliation path. |
| **Why It Matters** | The existing one-shot harness avoids retries and bounds event counts; neither proves backend exactly-once behavior. No such production guarantee is claimed here. |
| **Evidence / instrumentation** | [Evidence](properties/single-order-per-intent.md). Missing intent/commit ledger; fixture must not tautologically deduplicate every request and then credit the frontend. |

**Open Questions:**

- What cart-consumption/idempotency and user retry policy define one purchase intent when an acknowledgement is lost? `(needs human input)`

### confirmation-survives-cart-reset - Success remains tied to its committed order

| | |
|---|---|
| **Priority / confidence** | P1 / high |
| **Type** | Liveness |
| **Property** | After a successful fake order, its corresponding cart reset and delayed UI work can settle to confirmation for that order with cleared address drafts, rather than a stale checkout or empty-cart redirect. |
| **Invariant** | `Sometimes(commitKnown && correctConfirmation && draftsCleared && resetObserved)`, ID `confirmation-survives-cart-reset`; terminal quiet obligations also require matching order identity, not merely any confirmation/error. |
| **Antithesis Angle** | Emit placement then reset, hold confirmation initialization, and release an older checkout snapshot while rendering changes. |
| **Why It Matters** | A committed fake order should remain observable after cart cleanup; accepting a generic server error would miss this failure. |
| **Evidence / instrumentation** | [Evidence](properties/confirmation-survives-cart-reset.md). Missing commit/view correlation; existing Bombadil completion accepts error as well as confirmation. |

**Open Questions:** None for successful fixture replies and the corresponding order/cart; recovery from permanently missing order-details data is excluded.

### ambiguous-order-outcome-reached - Commit without acknowledgement is exercised

| | |
|---|---|
| **Priority / confidence** | P2 / high; exploration anchor |
| **Type** | Reachability |
| **Property** | The isolated workload reaches an outcome where the fixture commits an order but the frontend receives no successful acknowledgement. |
| **Invariant** | `Reachable` at the controller's correlated accepted-commit plus failed-client-outcome observation, ID `ambiguous-order-outcome-reached`. This measures hitting an outcome, not safety or eventual success. |
| **Antithesis Angle** | The fixture accepts then deliberately drops/fails the response while retaining the commit ledger. |
| **Why It Matters** | Prevents duplicate-order testing from silently covering only clean pre-commit failures. |
| **Evidence / instrumentation** | [Evidence](properties/ambiguous-order-outcome-reached.md). Missing outcome bridge and hosted marker; no browser branch-instrumentation claim. |

**Open Questions:** None for reaching the ambiguous outcome itself; retry policy is tracked by `single-order-per-intent`.

## Assumptions

- All actions target synthetic isolated fixtures; no real checkout or payment.
- Mutations are correlated using fixture-side operation records and browser
  identity/document generations, not mutable localStorage as ground truth.
- Candidate SUT hooks are test-only observations. Browser JavaScript automatic
  coverage instrumentation is not available according to consulted platform docs.
- P2 deterministic regressions run before the hosted pilot; do not pad hosted
  exploration with input-format tests.
- The initial pilot is one document/tab at a time in one synthetic profile.
  Shared-profile multi-tab identity/reset propagation is explicitly deferred
  pending a supported-session contract; isolated contexts are not a substitute
  for testing shared-tab state. No production multi-tab guarantee is inferred.

## Open Questions

- Hosted Chromium/Bombadil compatibility and JavaScript SDK access are unverified.
- Is the desired first implementation a local Bombadil extension or a hosted
  pilot? The distinction affects cost and observability, not the contract IDs.
- What backend protocol/merge/order semantics should the synthetic service model?
  Property-specific unresolved semantics are listed in their entries when needed.
