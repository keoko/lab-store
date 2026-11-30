# wishlist-transfer-outcome-consistency

## Evidence and focus

Wishlist-to-cart passes `cartApi.addProductsToCart` into the Wishlist container
(`blocks/commerce-wishlist/commerce-wishlist.js:76-82`). Cart-to-wishlist supplies
the cart update callback (`blocks/commerce-cart/commerce-cart.js:235-241`).
These wrappers do not implement rollback or compensation.

Copied cart addition reports returned errors before normal cart publication
(`scripts/__dropins__/storefront-cart/api.js:26`); copied item update can publish
returned cart data before reporting errors (`:113`). Callback rejection therefore
cannot be used as evidence that the underlying cart did not change.
Focuses: partial failure, integrity, two-surface observation, replay.

Bounded follow-up traced `Wishlist.js:3` and `WishlistToggle.js:3` re-exports to
`scripts/__dropins__/storefront-wishlist/containers/WishlistItem.js:17`:

- Wishlist-to-cart awaits cart add, then awaits wishlist removal. An add failure
  skips removal. Removal failure is caught by the helper and becomes false,
  but the move alert is still emitted.
- Cart-to-wishlist awaits wishlist add, updates local wishlisted state and emits
  the add alert, then awaits cart removal. Add failure skips removal. Removal
  failure is outside the addition catch, after local state and alert changed.

These sequences provide constructible one-sided outcomes without requiring
unsupported concurrent transfer legs.

## Scenario and independent oracle

Create synthetic cart and wishlist state. Record actual accepted mutation
effects independently on both sides. Arrange a one-sided transfer outcome
according to the actual callback sequence, including data-plus-errors replies.
After operations settle, explicitly refresh cart and wishlist successfully and
compare each rendered item/quantity set with its own actual fixture state.

The invariant permits an item on both surfaces when a destination commit and
failed removal produce that outcome. It does not demand atomic movement,
automatic rollback, compensation, a particular success label, or a backend
transaction protocol. An error must not cause the oracle to discard a recorded
commit.

## Instrumentation and coverage

Missing hosted dual-surface checker (`existing-assertions.md`). Capture transfer
operation IDs, callback start/settlement, fixture-side commits, refresh generation
and both rendered snapshots. Cart events and UI local caches are observations,
not independent truth.

Normal wishlist/cart flows have Cypress coverage, but the harness research did
not establish an isolated one-sided-failure contract. This gap-fill should reuse
the existing synthetic identity and cart model rather than add a live service.

## Assumptions

Both post-fault refreshes succeed. Fixture semantics follow actual emitted
operations; the model does not manufacture an unsupported transfer ordering.
Single tab; no automatic compensation or atomic-transfer claim.

## Open Questions

None for presentation of independently committed state after successful
refreshes. User-facing partial-success messaging requires a separate product
contract if added later.
