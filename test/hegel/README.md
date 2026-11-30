# Hegel property tests

Property-based tests for drop-in APIs, using [Hegel](https://hegel.dev). Bombadil (`test/bombadil`) explores the browser UI. These tests drive the real `@dropins/storefront-checkout` and `@dropins/storefront-cart` APIs through generated sequences of calls and shrink failures to minimal reproductions.

```sh
npm run test:hegel                         # ~10s
HEGEL_TEST_CASES=1000 npm run test:hegel   # deeper run
rm -rf .hegel                              # forget stored failing examples

# Against the ACCS sandbox (guest carts only, no orders; minutes, not seconds)
HEGEL_SANDBOX=1 node --test test/hegel/cart-sandbox.test.mjs test/hegel/cart-checkout-sandbox.test.mjs
```

Sandbox tests are skipped unless `HEGEL_SANDBOX=1`, so CI only runs the in-memory suites.

## How it works

- `dropin-realm.mjs` loads an installed drop-in bundle into a fresh `node:vm` context for each test case, so queues, the event bus, cookies and storage start empty. The bundle's minified ESM chunks are rewritten into compiled-once `vm.Script`s, because `vm.SourceTextModule` leaks every realm, about 0.7 MB per test case. Drop-in events travel over a realm-local `BroadcastChannel`; tests `await deliverEvents()` before reading what listeners stored.
- In `checkout-harness.mjs`, `createBackend()` is an in-memory Commerce GraphQL cart. Like Commerce, it executes top-level mutation fields serially and doesn't roll back earlier fields when a later one errors. It can inject network failures.
- `checkout-addresses.test.mjs` runs a Hegel state machine that interleaves shipping and billing edits, bill-to-shipping toggles and faults. After settling, it checks two things: each call rejects if and only if its request failed, and the cart published on `checkout/updated` matches the backend.
- `cart-harness.mjs` mounts the cart drop-in's listeners as a page does. `createCartBackend()` builds responses from a real sandbox cart (`fixtures/sandbox-cart.json`, ID scrubbed) and follows sandbox behavior: adds save valid items and report the rest in `user_errors`; a failed `updateCartItems` saves nothing; the cart has a total quantity limit. It can hold responses and release them in any order.
- `cart.test.mjs` interleaves adds, quantity updates and removals. After settling, it checks that each call rejects if and only if its request failed, and that both the published `cart/data` cart and the persisted cart match the backend.
- `sign-in.test.mjs` signs a guest in while cart changes are in flight. The backend models Commerce cart ownership (a customer token can't change a guest cart), `customerCart` and `mergeCarts`. After settling, it checks that the shopper's items were merged into the customer cart, no active guest cart with items is left behind, and the published cart matches it.
- `sandbox.mjs` is a `fetch` for drop-ins that talks to the ACCS sandbox. It sends requests one at a time, so the commit order is known, and can hold real responses and deliver them in any order. `cart-sandbox.test.mjs` runs the cart properties against it and also compares row totals, subtotal and grand total with Commerce. `cart-checkout-sandbox.test.mjs` loads the cart and checkout drop-ins into one realm, as on the checkout page. It interleaves cart changes with shipping-address changes and checks that checkout shows the address and shipping rates Commerce has.
- Each suite has a sensitivity test that seeds a stale-publish bug into the bundle in memory and asserts that the property catches it.

## Known gap: partial address commit (`todo`)

With bill-to-shipping on, `setShippingAddress` sends one mutation with both `setShippingAddressesOnCart` and `setBillingAddressOnCart(same_as_shipping: true)`. If Commerce rejects the shipping address (for example, `street: [""]`), it still commits billing as a copy of the previous shipping address. It returns that cart alongside `errors`, but the drop-in throws and never publishes it. Checkout then shows no billing address while the cart has one.

Reproduced against the ACCS sandbox with a guest cart. The two `todo` tests document it and will start passing once the drop-in publishes or refetches the cart after partial errors.

## Known cart gaps (`todo`)

Both reproduced against the ACCS sandbox with a guest cart.

- **Partial add not published.** `addProductsToCart([{ sku: 'ADB174', quantity: 2 }, { sku: 'NOT-A-SKU', quantity: 1 }])` rejects with `Could not find a product with SKU`, but Commerce saves ADB174 × 2 and returns that cart. The drop-in publishes nothing, so the mini-cart misses items the shopper has.
- **Unsaved quantity published.** Updating a line past the cart's quantity limit rejects with `You have reached the maximum amount of items.` Commerce keeps the old quantity, yet its response cart shows the requested one. `updateProductsFromCart` emits `cart/data` before checking errors, so the cart shows and persists the unsaved quantity.

- **No request ordering.** Whichever response arrives last is published. Hegel's minimal case is two adds of the same SKU whose responses arrive in reverse order; the cart shows 1 while Commerce holds 2. Confirmed by delivering real sandbox responses in reverse. Cart lines can update concurrently in the UI.

The sandbox caps a cart at 3 units. An add over the cap fails as a whole with a top-level `graphql-input` error. An update over the cap is rolled back, but its response echoes the requested quantities. The in-memory backend follows the same rules.

## Known sign-in gap (`todo`, model-based)

When `authenticated` fires, the storefront switches to the customer token at once, but the cart drop-in needs several round trips before it knows the customer cart. A cart change in that window targets the guest cart with the customer token. Commerce rejects it, `handleFetchError` resets the cart, and the change resolves `null` instead of rejecting. Then `initializeCart` finds no guest cart ID to merge, so the guest items disappear from the shopper's view. A sign-in without concurrent changes merges correctly. Needs a customer account to confirm on the sandbox.

## Known checkout-page gap (`todo`)

Reproduced against the ACCS sandbox. A cart change fires `cart/updated`, and checkout refetches the cart with `getCart`. That query runs outside the queue that orders checkout mutations. If a shipping address is saved while the refetch is slow, the stale cart arrives last and replaces it, so checkout shows no shipping address although Commerce has it.

On this page, the cart-side ordering gap heals itself: checkout's refetch emits `checkout/updated`, and the cart refreshes from Commerce. The checkout-side gap doesn't, because nothing refetches checkout afterwards. Random reordering rarely produces the exact order, so the gap has a deterministic test.

## Limitations

- The in-memory backends are models; sandbox mode checks them against Commerce where a guest cart suffices. Checkout validation covers only required fields and stores street lines verbatim. The cart backend models simple products only, without coupons, options or price rules.
- These tests don't cover the UI. `blocks/commerce-checkout` uses the drop-in's `setAddressOnCart`, which logs rejections with `console.error`.
