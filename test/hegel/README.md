# Hegel property tests

Property-based tests for checkout drop-in APIs, using [Hegel](https://hegel.dev). Bombadil (`test/bombadil`) explores the browser UI. These tests drive the real `@dropins/storefront-checkout` API through generated sequences of calls and shrink failures to minimal reproductions.

```sh
npm run test:hegel                         # ~10s
HEGEL_TEST_CASES=1000 npm run test:hegel   # deeper run
rm -rf .hegel                              # forget stored failing examples
```

## How it works

- `checkout-harness.mjs` loads the installed drop-in bundle into a fresh `node:vm` context for each test case, so the mutation queue, event bus and checkout state start empty. The bundle's minified ESM chunks are rewritten into compiled-once `vm.Script`s, because `vm.SourceTextModule` leaks every realm, about 0.7 MB per test case.
- `createBackend()` is an in-memory Commerce GraphQL cart. Like Commerce, it executes top-level mutation fields serially and doesn't roll back earlier fields when a later one errors. It can inject network failures.
- `checkout-addresses.test.mjs` runs a Hegel state machine that interleaves shipping and billing edits, bill-to-shipping toggles and faults. After settling, it checks two things: each call rejects if and only if its request failed, and the cart published on `checkout/updated` matches the backend.
- A sensitivity test seeds a stale-response bug into the bundle in memory and asserts that the property catches it.

## Known gap: partial address commit (`todo`)

With bill-to-shipping on, `setShippingAddress` sends one mutation with both `setShippingAddressesOnCart` and `setBillingAddressOnCart(same_as_shipping: true)`. If Commerce rejects the shipping address (for example, `street: [""]`), it still commits billing as a copy of the previous shipping address. It returns that cart alongside `errors`, but the drop-in throws and never publishes it. Checkout then shows no billing address while the cart has one.

Reproduced against the ACCS sandbox with a guest cart. The two `todo` tests document it and will start passing once the drop-in publishes or refetches the cart after partial errors.

## Limitations

- The backend is a model. Its validation covers only required fields, and it stores street lines verbatim.
- These tests don't cover the UI. `blocks/commerce-checkout` uses the drop-in's `setAddressOnCart`, which logs rejections with `console.error`.
