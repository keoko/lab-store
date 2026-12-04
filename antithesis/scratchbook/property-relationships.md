---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Property relationships

## Summary

Scope answer, verbatim: "Just this directory".

Relationships are suspected shared mechanisms, not formal proofs. Slugs are the
catalog's canonical IDs; an earlier passing witness does not discharge later
quiet-phase obligations.

## Personalization context cluster

- `consent-context-exclusion` and `recommendation-context-converges` share the
  consent generation, request-context snapshot and delayed provider boundary.
  Correct exclusion does not imply fresh rendering; fresh rendering does not
  imply correct privacy fields.
- `recommendation-single-flight` constrains resource ownership during the same
  schedules. It must be paired with convergence: dropping every reload is not
  successful serialization.

## Boot and optional-content cluster

- `placeholder-single-flight` stresses shared initialization resources used by
  independently mounted drop-ins.
- `initial-page-recovers` exercises the full configuration/decoration path.
  It does not imply `index-retry-recovers`, which requires a same-document
  explicit helper retry rather than a new document.
- `optional-fragment-isolation` checks live DOM ownership across late inserts.
  It complements boot recovery because it begins after an unrelated control
  mounted.
- `navigation-panel-intent` shares fragment loading and delayed mutation of the
  DOM, but adds final user intent and accessibility-state observations.
- `history-storage-recovery` adds a key-scoped optional-persistence failure
  before a supported fresh navigation. It complements `cart-state-converges`
  and does not claim that essential browser storage can be disabled indefinitely.

## Foreground intent cluster

- `pdp-no-overlapping-mutations` owns one pending foreground action while other
  product/customer events modify UI state.
- `search-intent-converges` owns the latest search intent while requests and URL
  changes race.
- These have a common generation/correlation technique, but neither implies the
  other: single-flight writes and latest-intent reads are different contracts.

## Cart and identity cluster

- `auth-context-current-epoch` and `cart-reset-fences-old-completions` share
  identity/cart generations but protect different publications: pricing/header
  state versus cookie/cache/cart state.
- `cart-state-converges` checks settled cross-surface quantities and identity
  against the independent ledger. It cannot replace either epoch safety check:
  the wrong identity's cart can be internally well formed.
- `pdp-no-overlapping-mutations` prevents one class of extra operations feeding
  the cart; it does not imply ledger agreement for all other entrypoints.
- `wishlist-transfer-outcome-consistency` extends settled observation to two
  independently committed surfaces. It does not derive atomic transfer or
  compensation from `cart-state-converges`.
- `fresh-navigation-store-isolation` adds a root/store dimension separate from
  shopper identity. It checks a supported fresh-document boundary, not
  same-document or shared-tab hot switching.

## Checkout and terminal outcome cluster

- `addresses-settled-before-submit` and `checkout-form-single-live-instance`
  share scheduled render/edit work, but a unique form can still submit stale
  data and a current address can still have duplicate DOM owners.
- `payment-before-order` adds the strict fake-payment epoch prerequisite.
  Correct address settlement does not imply correct payment identity.
- `single-order-per-intent` requires an agreed retry/backend model.
  `ambiguous-order-outcome-reached` proves its difficult lost-acknowledgement
  precondition actually happened; the marker alone proves no safety guarantee.
- `confirmation-survives-cart-reset` checks success presentation after cleanup.
  A correct confirmation cannot prove only one order committed, and one commit
  cannot prove the frontend displayed it.
- `cart-reset-fences-old-completions` shares reset timing with confirmation,
  but order success must be correlated to its own cart/intent rather than treated
  as permission to ignore all later resets.

## Dominance cautions

No dominance is asserted merely because two properties use the same event bus.
DOM, retained events, cached state and fixture operation history are distinct
observation surfaces. In particular, a consistent local cart or one observed
confirmation cannot prove backend exactly-once order creation.

## Assumptions

The fixture ledger is independent of UI caches and preserves scenario epochs.
Each property's assertion ID has one logical checker location.

## Open Questions

- Any stronger implication between properties should be demonstrated with the
  implemented oracle before using it to remove coverage.
