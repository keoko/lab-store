# history-storage-recovery

## Evidence and focus

The evaluation identified a missing oracle for a risk already in the SUT
analysis. `scripts/commerce.js:737-776` records product/purchase histories with
JSON parsing and localStorage writes inside ACDL listeners.
`blocks/product-recommendations/product-recommendations.js:53-75,96-118`
guards reads/parsing but calls `removeItem` during cleanup, including inside the
catch path. A storage exception at cleanup is not automatically handled by
having a catch around the original read.
Focuses: optional persistence, event delivery, recovery, cross-component effects.

These are source mechanisms to exercise, not a reproduced cart/order incident.

## Scenario and independent oracle

Create and acknowledge a synthetic cart using the fixture ledger. During a
product/cart/order-related ACDL event, either put invalid JSON in a
store-specific history key or inject an exception on access to that optional
history key. Do not deny session cart/config storage as a side effect.
After the fault, restore storage, repair/clear **only** the two history keys,
and navigate to a fresh cart document using the same synthetic session.
Require usable cart controls and identity/quantity agreement with the independent
fixture acceptances by the healthy quiet deadline.

This contract intentionally permits degradation during storage failure and
explicit recovery/navigation afterward. It does not require atomic history
writes, lossless cross-tab histories, or full operation when essential storage
is permanently unavailable. Do not clear cart identity or the fixture ledger
to manufacture a passing recovery.

## Instrumentation and coverage

Hosted assertion and key-scoped fault/recovery observation are missing
(`existing-assertions.md`). Use test-only storage method hooks restricted to
the current store's `productViewHistory` and `purchaseHistory`, plus the existing
fixture cart ledger and actual recovery-document controls.

Corrupt-input/error-path cases should run deterministically before combining
them with delayed commerce event publication in hosted exploration.
Existing local cart formulas alone do not describe optional-history fault
recovery; no such executed result is claimed.

## Assumptions

Essential cart/config/session storage remains available; optional history access
is restored and made valid before the recovery deadline starts. Single tab.

## Open Questions

None within this supported fresh-navigation recovery scenario.
