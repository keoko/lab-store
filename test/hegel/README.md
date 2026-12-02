# Hegel property tests

Property-based tests for drop-in APIs, using [Hegel](https://hegel.dev). Bombadil (`test/bombadil`) explores the browser UI. These tests drive the real `@dropins/storefront-checkout` and `@dropins/storefront-cart` APIs through generated sequences of calls and shrink failures to minimal reproductions.

```sh
npm run test:hegel                         # ~10s
HEGEL_TEST_CASES=1000 npm run test:hegel   # deeper run
rm -rf .hegel                              # forget stored failing examples

# Against the ACCS sandbox (no orders; minutes, not seconds)
HEGEL_SANDBOX=1 node --test test/hegel/*-sandbox.test.mjs test/hegel/*-model.test.mjs
```

Sandbox tests are skipped unless `HEGEL_SANDBOX=1`, so CI only runs the in-memory suites. They use guest carts, and the sign-in tests create a throwaway `@example.com` customer that they delete afterwards.

Tests named `known gap (…)` document known drop-in gaps. They run in the default suite through `knownGap()` (`known-gap.mjs`), which passes only while the test fails on the assertion that shows the gap. It fails when the gap stops reproducing, so a drop-in upgrade that fixes a gap is noticed, and it rethrows any other error, so a broken harness can't pass as a known gap. Sandbox gaps are `todo` tests, and `todo-reporter.mjs` prints a GitHub Actions warning when one starts passing. `.github/workflows/dropin-canary.yaml` runs the suite weekly against the latest published drop-ins.

## How it works

- `dropin-realm.mjs` loads an installed drop-in bundle into a fresh `node:vm` context for each test case, so queues, the event bus, cookies and storage start empty. The bundle's minified ESM chunks are rewritten into compiled-once `vm.Script`s, because `vm.SourceTextModule` leaks every realm, about 0.7 MB per test case. Drop-in events travel over a realm-local `BroadcastChannel`; tests `await deliverEvents()` before reading what listeners stored.
- In `checkout-harness.mjs`, `createBackend()` is an in-memory Commerce GraphQL cart. Like Commerce, it executes top-level mutation fields serially and doesn't roll back earlier fields when a later one errors. Both backends can inject network failures before Commerce commits a request (`network-before-commit`) or after it, losing the response (`network-after-commit`).
- The checkout backend validates addresses as the sandbox does. It checks, in order: the country, the region, a 2-line street limit, missing required fields (all reported, with region text that a required-region country can't resolve), then name, city and phone formats (one combined message). Country and region rules come from `fixtures/sandbox-countries.json`, a snapshot of the store's `countries` and `storeConfig` (required-region and optional-postcode countries). Region text that matches no code is read as a region ID if PHP considers it numeric. The shipping address is updated in place: omitted fields keep their old values, and an omitted region is resolved again from the old label. Billing is replaced. Empty strings are stored as null, though the saving mutation's response shows them as sent. When a request has several fields, only the first failing field's errors are reported. `checkout-model.test.mjs` (sandbox only) checks the fixture against the store and compares random shipping and billing sequences with Commerce: errors, responses and stored addresses.
- `checkout-addresses.test.mjs` runs a Hegel state machine that interleaves shipping and billing edits, bill-to-shipping toggles and faults. Addresses include ones Commerce rejects; only a shipping address drawn while bill-to-shipping is on must be valid, because a rejection there hits the partial-commit gap. After settling, it checks two things: each call rejects if and only if its request failed, and the cart published on `checkout/updated` matches the backend.
- `cart-harness.mjs` mounts the cart drop-in's listeners as a page does. `createCartBackend()` builds responses from a real sandbox cart (`fixtures/sandbox-cart.json`, ID scrubbed) and follows sandbox behavior: adds save valid items and report the rest in `user_errors`; a failed `updateCartItems` saves nothing; the cart has a total quantity limit. It can hold responses and release them in any order.
- `cart.test.mjs` interleaves adds, quantity updates, option changes on the `BOMBADIL-TEE` configurable product, coupon changes and removals, with the sandbox's 3-unit cart limit. The main property uses only behavior checked against the sandbox (simple products, `BOMBADIL-TEE`, `10-OFF` and `HEGEL25`). Configurable adds draw only in-stock variants, because a mixed add with an unsalable item hits the partial-add gap; option changes draw any selection. Adds and coupons over the limit are drawn and rejected as a whole; quantity updates and option changes are drawn only within the limit, because over it they hit the unsaved-quantity gap. Updates also target lines removed earlier, as a stale UI would; the drop-in must reject those without a request. After settling, it checks that each call rejects if and only if one of its requests failed, that both the published `cart/data` cart and the persisted cart match the backend, and that the published coupons, discount and grand total match it.
- `sign-in.test.mjs` signs a guest in while cart changes are in flight. The backend models Commerce cart ownership (a customer token can't change a guest cart), `customerCart` and `mergeCarts`. After settling, it checks that the shopper's items were merged into the customer cart, no active guest cart with items is left behind, and the published cart matches it.
- `sandbox.mjs` is a `fetch` for drop-ins that talks to the ACCS sandbox. It sends requests one at a time, so the commit order is known, and can hold real responses and deliver them in any order. `cart-sandbox.test.mjs` runs the cart properties, including option changes, against it and also compares row totals, subtotal and grand total with Commerce. `cart-checkout-sandbox.test.mjs` loads the cart and checkout drop-ins into one realm, as on the checkout page. It interleaves cart changes with shipping-address changes and checks that checkout shows the address and shipping rates Commerce has.
- `cart-model.test.mjs` checks the cart model itself: it sends the same random add, update and coupon sequences to `createCartBackend()` and to the sandbox, and compares errors, response lines, stored lines and prices: applied coupons, per-line and cart discounts, and grand total. Configurable lines are keyed by variant SKU. Commerce ignores the order of `selected_options` and repeated values; an option given several values takes the highest value id, and an unknown value or a missing option fails with `REQUIRED_PARAMETER_MISSING`. An out-of-stock variant fails with `NOT_SALABLE`. It uses `10-OFF` and `HEGEL25`, 10% and 25% coupons with no conditions created on the sandbox, and an ADB156 line at $0.75 so discounts need rounding. Commerce rounds each line's discount half up and sums the lines, matches codes case-insensitively and reports the stored code, and drops coupons when the cart empties. It checks coupon errors in order: more than one coupon, an empty cart, then unknown codes. `REPLACE` counts the codes as sent; `APPEND` counts the applied coupons plus the distinct codes sent (case-sensitive, so `10-OFF` and `10-off` together count as two) that aren't applied yet (case-insensitive).
- `sign-in-sandbox.test.mjs` signs a real customer in with the guest cart on the sandbox.
- Each suite has a sensitivity test that seeds a stale-publish bug into the bundle in memory and asserts that the property catches it.

## Known gap: partial address commit

With bill-to-shipping on, `setShippingAddress` sends one mutation with both `setShippingAddressesOnCart` and `setBillingAddressOnCart(same_as_shipping: true)`. If Commerce rejects the shipping address (for example, `street: [""]`), it still commits billing as a copy of the previous shipping address. It returns that cart alongside `errors`, but the drop-in throws and never publishes it. Checkout then shows no billing address while the cart has one.

Reproduced against the ACCS sandbox with a guest cart. The two `known gap (partial address commit)` tests document it and will fail once the drop-in publishes or refetches the cart after partial errors.

## Commerce finding: numeric region text

On countries that don't require a region, region text such as `1.5`, `.5` or `2147483648` makes `setShippingAddressesOnCart` and `setBillingAddressOnCart` fail with `Internal server error`, after the address is saved. The drop-in then rejects although Commerce changed the cart. `checkout-model.test.mjs` models it; no drop-in test covers it.

## Possible checkout gap: stale shipping fields

Because Commerce updates the shipping address in place, switching from a US address in Texas to a GB address without a region or postcode keeps "Texas" as the region text and the old postcode. The drop-in omits undefined fields, so it can save such a mix. Not covered by a test.

## Known cart gaps

Reproduced against the ACCS sandbox with a guest cart, except where noted.

- **Partial add not published.** `addProductsToCart([{ sku: 'ADB174', quantity: 2 }, { sku: 'NOT-A-SKU', quantity: 1 }])` rejects with `Could not find a product with SKU`, but Commerce saves ADB174 × 2 and returns that cart. The drop-in publishes nothing, so the mini-cart misses items the shopper has.
- **Unsaved quantity published.** Updating a line past the cart's quantity limit rejects with `You have reached the maximum amount of items.` Commerce keeps the old quantity, yet its response cart shows the requested one. `updateProductsFromCart` emits `cart/data` before checking errors, so the cart shows and persists the unsaved quantity.

- **Option change not atomic.** `updateProductsFromCart([{ uid, quantity, optionsUIDs }])` adds the new variant, then removes the old line in a second request. If the removal fails, Commerce has both variants, but the drop-in rejects without publishing the cart the add returned, so the shopper pays for a line the cart doesn't show. The add and removal are checked against the sandbox; the failed removal is injected in the model.
- **Lost response not reconciled.** If the connection drops after Commerce commits a change, the drop-in rejects and never refetches, so the cart misses the change until the next successful one, and a retry can add the item twice. Checkout has the same gap for addresses. Model only: the sandbox transport doesn't drop responses.
- **No request ordering.** Whichever response arrives last is published. Hegel's minimal case is two adds of the same SKU whose responses arrive in reverse order; the cart shows 1 while Commerce holds 2. Confirmed by delivering real sandbox responses in reverse. Cart lines can update concurrently in the UI.

The sandbox caps a cart at 3 units. An add checks each new line against the cart stored before the request, but if it grows a line that was already stored, it also checks the cart's resulting total. An add over the cap fails as a whole with a top-level `graphql-input` error. `updateCartItems` processes items in order: quantity 0 removes a line, unknown or already removed IDs are ignored when removing, and a nonzero quantity for an unknown ID stops with `COULD_NOT_FIND_CART_ITEM`. The cap applies to the cart with the new quantities, in any order, but removed lines still count at their stored quantity: lowering A from 2 to 1 and raising B from 1 to 2 works; removing A and raising B to 3 doesn't. An update that only removes lines is never over the cap. Any error rolls back the whole update, but an over-cap response echoes the requested quantities. The in-memory backend follows the same rules, and `cart-model.test.mjs` checks it.

A Commerce quirk, not a drop-in gap: one add of 3 × A and 3 × B to an empty cart is accepted, because each new line is checked separately. After that, even lowering a quantity is rejected, and only removals work. Applying a new coupon to such a cart also fails with `You have reached the maximum amount of items.` (after the coupon-code checks); keeping the applied coupon works.

A sandbox quirk, not a drop-in gap: `applyCouponsToCart(input: { coupon_codes: [], type: REPLACE })` sometimes fails with `Internal server error`, while `APPEND` succeeds. It happens on an empty cart and on carts over the quantity cap, such as ADB150 × 3 with another line, with or without a coupon applied, but not on ADB174 × 3 with ADB150 × 2. The cart's `Coupons` container sends this call when the last coupon is removed. The model doesn't reproduce it, and `cart-model.test.mjs` doesn't send it.

## Known sign-in gaps

Both reproduced on the sandbox with a throwaway customer. A sign-in without concurrent work merges correctly.

- **Cart change during sign-in.** When `authenticated` fires, the storefront switches to the customer token at once, but the cart drop-in needs several round trips before it knows the customer cart. A cart change in that window targets the guest cart with the customer token. Commerce rejects it, `handleFetchError` resets the cart, and the change resolves `null` instead of rejecting. `initializeCart` then finds no guest cart ID to merge. On the sandbox it's worse than in the model: the drop-in tries `createGuestCart`, which Commerce rejects for a signed-in customer, and ignores the error. The cart stays empty and every later add throws `Cannot read properties of null (reading 'cart')` until reload. The guest items stay in the unmerged guest cart.
- **Sign-in during cart initialization.** If the shopper signs in while the page-load `initializeCart` is still reading the guest cart, the sign-in's `initializeCart` returns early because `state.initializing` is set. The cart keeps showing the guest cart, nothing is merged, and later adds resolve `null` because the customer token can't change the guest cart.

## Known checkout-page gap (`todo`)

Reproduced against the ACCS sandbox. A cart change fires `cart/updated`, and checkout refetches the cart with `getCart`. That query runs outside the queue that orders checkout mutations. If a shipping address is saved while the refetch is slow, the stale cart arrives last and replaces it, so checkout shows no shipping address although Commerce has it.

On this page, the cart-side ordering gap heals itself: checkout's refetch emits `checkout/updated`, and the cart refreshes from Commerce. The checkout-side gap doesn't, because nothing refetches checkout afterwards. Random reordering rarely produces the exact order, so the gap has a deterministic test.

## Limitations

- The in-memory backends are models; sandbox mode checks them against Commerce where a guest cart suffices. The checkout model doesn't cover field length limits other than street lines, or regions and countries added after the fixture snapshot. The cart backend models simple products, the sandbox's `BOMBADIL-TEE` configurable product (Size × Color, six $20 variants, Blue-L out of stock), and two percent-off coupons with at most one applied, without customizable options or other price rules. Adding a variant SKU directly, which creates a separate simple line, isn't modeled because the drop-in doesn't do it. Whether out-of-stock or unresolved configurable items count toward the add cap is unchecked. Both coupons are checked against the sandbox. Merging carts ignores guest-cart coupons, unchecked. Adding the new variant before removing the old line also means that, with the sandbox's 3-unit cap, an option change on a full cart is rejected.
- These tests don't cover the UI. `blocks/commerce-checkout` uses the drop-in's `setAddressOnCart`, which logs rejections with `console.error`.
