# Hegel property tests

Property-based tests for drop-in APIs, using [Hegel](https://hegel.dev). Bombadil (`test/bombadil`) explores the browser UI. These tests drive the real `@dropins/storefront-checkout` and `@dropins/storefront-cart` APIs through generated sequences of calls and shrink failures to minimal reproductions.

```sh
npm run test:hegel                         # ~10s
HEGEL_TEST_CASES=1000 npm run test:hegel   # deeper run
rm -rf .hegel                              # forget stored failing examples
```

## How it works

- `dropin-realm.mjs` loads an installed drop-in bundle into a fresh `node:vm` context for each test case, so queues, the event bus, cookies and storage start empty. The bundle's minified ESM chunks are rewritten into compiled-once `vm.Script`s, because `vm.SourceTextModule` leaks every realm, about 0.7 MB per test case. Drop-in events travel over a realm-local `BroadcastChannel`; tests `await deliverEvents()` before reading what listeners stored.
- In `checkout-harness.mjs`, `createBackend()` is an in-memory Commerce GraphQL cart. Like Commerce, it executes top-level mutation fields serially and doesn't roll back earlier fields when a later one errors. It can inject network failures.
- `checkout-addresses.test.mjs` runs a Hegel state machine that interleaves shipping and billing edits, bill-to-shipping toggles and faults. After settling, it checks two things: each call rejects if and only if its request failed, and the cart published on `checkout/updated` matches the backend.
- `cart-harness.mjs` mounts the cart drop-in's listeners as a page does. `createCartBackend()` builds responses from a real sandbox cart (`fixtures/sandbox-cart.json`, ID scrubbed) and follows sandbox behavior: adds save valid items and report the rest in `user_errors`; a failed `updateCartItems` saves nothing; the cart has a total quantity limit. It can hold responses and release them in any order.
- `cart.test.mjs` interleaves adds, quantity updates and removals. After settling, it checks that each call rejects if and only if its request failed, and that both the published `cart/data` cart and the persisted cart match the backend.
- Each suite has a sensitivity test that seeds a stale-publish bug into the bundle in memory and asserts that the property catches it.

## Known gap: partial address commit (`todo`)

With bill-to-shipping on, `setShippingAddress` sends one mutation with both `setShippingAddressesOnCart` and `setBillingAddressOnCart(same_as_shipping: true)`. If Commerce rejects the shipping address (for example, `street: [""]`), it still commits billing as a copy of the previous shipping address. It returns that cart alongside `errors`, but the drop-in throws and never publishes it. Checkout then shows no billing address while the cart has one.

Reproduced against the ACCS sandbox with a guest cart. The two `todo` tests document it and will start passing once the drop-in publishes or refetches the cart after partial errors.

## Known cart gaps (`todo`)

Both reproduced against the ACCS sandbox with a guest cart.

- **Partial add not published.** `addProductsToCart([{ sku: 'ADB174', quantity: 2 }, { sku: 'NOT-A-SKU', quantity: 1 }])` rejects with `Could not find a product with SKU`, but Commerce saves ADB174 × 2 and returns that cart. The drop-in publishes nothing, so the mini-cart misses items the shopper has.
- **Unsaved quantity published.** Updating a line past the cart's quantity limit rejects with `You have reached the maximum amount of items.` Commerce keeps the old quantity, yet its response cart shows the requested one. `updateProductsFromCart` emits `cart/data` before checking errors, so the cart shows and persists the unsaved quantity.

A third gap comes from the model, not the sandbox: the drop-in has no request ordering, so whichever response arrives last is published. Hegel's minimal case is two adds of the same SKU whose responses arrive in reverse order; the cart shows 1 while Commerce holds 2. Cart lines can update concurrently in the UI.

## Limitations

- The backends are models. Checkout validation covers only required fields and stores street lines verbatim. The cart backend models simple products only, without coupons, options or price rules.
- These tests don't cover the UI. `blocks/commerce-checkout` uses the drop-in's `setAddressOnCart`, which logs rejections with `console.error`.
