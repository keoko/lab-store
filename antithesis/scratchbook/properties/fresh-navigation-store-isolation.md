# fresh-navigation-store-isolation

## Evidence and focus

`scripts/initializers/index.js:10-15` derives the persisted website identity
from the root path. At `:174-185`, a mismatch clears the cart-ID cookie,
session cart-ID/data/shipping caches and local cart-authentication flag, then
records the new root. Cart events subsequently persist IDs (`:141-145,187-188`).
ACO request hooks mirror current configured catalog fields at `:112-129`;
the wishlist initializer captures its configured Store header at
`scripts/initializers/wishlist.js:11-24`.

The startup/prerender activation path is at
`scripts/initializers/index.js:229-247`; no ordinary in-document store-switch
contract was established. Existing store-switch coverage is skipped
(`cypress/src/tests/b2c/verifyStoreSwitcher.spec.js:16`).
Focuses: configuration transitions, store isolation, persistence, lifecycle.

## Scenario and independent oracle

Configure two same-origin synthetic roots `/a` and `/b` with distinct fixture
Store/catalog headers. Root path and header value are separate model fields.
Populate A's persisted website cookie and the specifically cleared cart fields.
Hold A work, perform a **fresh-document same-tab navigation** to B, complete B's
configuration/initialization, then observe cache writes and outgoing requests.

Require B's root cookie, no A cart ID in the cleared locations, and B's configured
store/header/cart context on B operations. Observe any old completion rather
than assume JavaScript from a discarded document remains executable.
Repeat in reverse. Store-scoped history keys may remain in storage; their mere
existence is not a violation or a requirement to delete another store's history.

## Instrumentation and coverage

Missing hosted store-transition checker (`existing-assertions.md`). Use
controller document generations, configured root/header expectations, observed
cookie/cache transitions and fixture request logs. Authentication epochs alone
cannot detect a wrong-store operation by the same shopper.

## Assumptions

The workload explicitly supplies valid two-root configurations. It does not
rely on a currently available selector widget or assert pricing/currency/merge
rules. Root transition is fresh navigation, not unsupported hot reconfiguration.

## Open Questions

None within the explicit fresh-navigation fixture contract.
