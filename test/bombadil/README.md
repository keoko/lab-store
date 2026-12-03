# Bombadil storefront pilot

Start the local EDS server with `npm start`, then run:

```sh
npm run test:bombadil
npm run test:bombadil -- --allow-cart
```

The default is read-only UI exploration. `--allow-cart` explicitly permits guest
cart add/remove and quantity changes on the sandbox configured in this repo.
The runner checks the local `/config.json` endpoint matches that sandbox before
allowing mutations. Use only test data; guest carts may remain on the backend
after the browser closes. Read-only runs start on search; cart-enabled runs start
on the Youth tee PDP and can navigate to the cart after an item is added.

Runs are headless and limited to one minute by default, with a five-minute cap:

```sh
npm run test:bombadil -- --allow-cart --time-limit 3m
npm run test:bombadil -- --width 390 --height 844
npm run test:bombadil -- --url 'http://localhost:3000/search?filter=color%3A100%25'
npm run test:bombadil:checks
```

Time limits are positive `<n>s` or `<n>m` values; viewport dimensions must be
100–9999 pixels. `--url` must be a local `localhost`/`127.0.0.1` URL on a path
allowed by the selected scope.

## Cart-only exploration

```sh
npm run test:bombadil -- --scope cart --allow-cart
```

This starts and stays on `/cart`, with no PDP/search navigation or back/forward
actions. An empty guest cart is seeded once with one Youth tee and one Recycled
performance hat through the cart API, without visiting a product page. Subsequent
quantity changes and removals use UI controls. Removing every item leaves the
cart empty; setup does not repeatedly refill it.

Omit `--allow-cart` for a read-only cart run without seeding or mutation.
Console-error filtering, readiness, cart-cache and badge properties still apply.
The original multi-page pilot remains available with the default
`--scope storefront`.

## Keyboard-only modal contracts

```sh
npm run test:bombadil -- --scope checkout --allow-cart --keyboard
npm run test:bombadil -- --scope cart --allow-cart --keyboard
npm run test:bombadil -- --scope checkout --allow-cart --keyboard --width 390 --height 844
```

Checkout mode seeds and prepares synthetic guest checkout, then exercises the
Sign in dialog without entering credentials or submitting it. Cart mode starts
with an empty guest cart and adds the configurable `BOMBADIL-TEE` in Red/S,
using option UIDs read from Catalog Service, so the real cart Edit button exists.
It verifies the effective runtime core endpoint before adding the item.
The cart must support configurable-item editing (enabled in the current content).

Setup uses APIs and scripted field filling; it focuses the dialog trigger once.
Dialog activation, forward traversal and dismissal then use Bombadil's real
Enter, Tab and Escape key actions, never synthetic keyboard events or `.click()`.
After at least a full forward tab cycle, extra Tabs or Escape are chosen randomly.
The probe monitors focus between snapshots and `dialogKeyboardContract` checks:

- Keyboard activation opens the dialog within 15 seconds.
- Focus does not escape to background page controls or remain on hidden/inert
  content. Chromium's native tab boundary at browser chrome/body is not a
  background-control escape.
- Escape dismisses the dialog within two seconds.
- Focus returns to the still-visible trigger within one second and remains there
  for 300 ms.

`keyboardNeverPlacesOrders` fails on any blocked or observed order.
`keyboard.json` records traversal, dismissal, restoration and any failures.
The runner requires a complete cycle, at least three Tab presses and two distinct
dialog focus targets: a short run or missing dialog cannot pass silently. It exits
with `2` for recorded contract failures and `1` for incomplete coverage or setup
errors.
`keyboardScenarioCompletes` also gives the complete scenario a two-minute bound.
The probe completes one open/traverse/dismiss cycle per run; repeated re-opening,
typing into dialogs and Shift+Tab are not covered. Bombadil 0.8.0's `PressKey`
does not expose modifier chords.

Both modes reject fuzzing, order flags, customer modes, a non-default `--sku`,
`--faults`, `--payment-transitions` and `--coupon-code`. Checkout mode allows
only `/cart` and `/checkout`; cart mode only `/cart`. Cart setup also requires a
fresh guest with an empty cart.
No sign-in or product-update submission is generated, and the shared fetch guard
blocks order requests. Guest carts remain on the sandbox. Browser fixtures use
the actual shared modal implementation behind a checkout-style Sign in trigger at
desktop, tablet and mobile widths (the cart Edit trigger has no fixture);
deliberately broken focus containment, Escape and restoration must fail.

## Product page add-to-cart integrity

```sh
npm run test:bombadil -- --scope pdp --allow-cart --time-limit 3m
```

This stays on the configurable test product `/products/bombadil-test-tee/bombadil-tee`
(SKU `BOMBADIL-TEE`: Color Red/Blue × Size S/M/L, $20 each, `BOMBADIL-TEE-Blue-L`
at quantity 0; created in the sandbox admin). Bombadil picks enabled color and
size options, edits the quantity with real key presses or the +/- buttons, opens
shared variant links (`?optionsUIDs=`, the only way to reach Blue/L), reloads and
clicks Add to Cart.

Each Add to Cart click is checked against two fresh, uncached `cart` GraphQL reads
taken just before and after it, not against the drop-in's cache:

- `addToCartMatchesShownSelection`: with the button enabled and no error alert,
  exactly one line changes. It must be `BOMBADIL-TEE` with the color and size
  shown, grow by the quantity shown and cost the price shown. A disabled button or
  an error alert must leave the cart unchanged. No line may disappear, and
  Blue/L must never be in the cart.
- `outOfStockSelectionCannotBeAdded`: while Blue/L is shown, Add to Cart is disabled.
- `addToCartCheckCompletes`: each check finishes within 30 seconds.
- `cartCacheMatchesBackendAfterAdd`: within 5 seconds of each check, the cart
  drop-in cache (`DROPIN__CART__CART__DATA`, which drives the badge and mini cart)
  holds the same variant SKUs, quantities and total as the fresh backend read.
- `staysOnProductPage` and `productPageBecomesUsable` (ready within 15 seconds)
  bound the run to the test product.

The check runs in the page under a sessionStorage lock, and only a wait action is
offered until it finishes. The sandbox caps a guest cart at 3 items; later adds
show "You have reached the maximum amount of items." and are checked as rejected
adds. Once the cart holds 2 or more items, an `emptyCartNearCap` action removes
every line through the cart drop-in so later adds can succeed again. `pdp-cart.json` beside the trace records the counts and the first mismatch
with both cart reads, plus the first stale cache. The runner fails if no add was
verified.

### Fault injection

```sh
npm run test:bombadil -- --scope pdp --allow-cart --faults --time-limit 3m
```

`--faults` (only with `--scope pdp`) adds `?bombadil-faults=1` to the start URL (variant links and reloads
keep it), which also offers Add to Cart clicks with one fault injected into that
click's `addProductsToCart` request by a one-shot `window.fetch` wrapper:

| Fault | Effect | Expected |
|---|---|---|
| `delay` | response delayed 3 s | normal add |
| `fail` | HTTP 500, request never sent | error alert, cart unchanged |
| `offline` | `Failed to fetch`, request never sent | error alert, cart unchanged |
| `lostResponse` | request applied, then `Failed to fetch` | error alert; cart unchanged or holding exactly the shown add |

A failing fault with no alert is a `silentFailure`. Fault-free adds stay the most
frequent. Manual probing found that after `lostResponse` the backend has the item
but the cache and badge keep the old count, with no recovery without a reload, so
expect `cartCacheMatchesBackendAfterAdd` to fail in this mode.

## Checkout-only exploration

```sh
npm run test:bombadil -- --scope checkout --allow-cart
npm run test:bombadil -- --scope checkout --allow-cart --allow-order
```

Checkout runs seed one guest item on `/cart`, then explore `/checkout` with
synthetic address data and an undeliverable `example.invalid` email. Only offline
check/money-order payment and flat-rate shipping are selected; hosted payment,
authentication and account-creation controls are never used.

Order placement is disabled unless `--allow-order` is supplied. With that opt-in,
the runner permits at most one submission attempt per run, after verifying the
fresh backend cart contains the synthetic guest data and offline payment.
Failed submissions are not automatically retried. Order confirmation may render
at `/order-details` without leaving the checkout block. Test orders remain on
the sandbox; no cancellation or deletion is performed.

Checkout runs must start on `/cart`. `staysInCheckoutFlow` limits navigation to
`/cart`, `/checkout` and `/order-details`. Readiness must complete within 20
seconds (`checkoutBecomesUsable`), and an order attempt must reach confirmation
or display a server error within 30 seconds (`orderAttemptCompletes`). Duplicate
order events are reported by `atMostOneTestOrder`.

### Persisted-order integrity

```sh
npm run test:bombadil -- --scope checkout --allow-cart --allow-order --verify-order-data --time-limit 90s
```

This mode uses the real checkout UI and creates at most one synthetic sandbox
order with offline `checkmo` payment and flat-rate shipping. It edits shipping
from `100 Test Street` to `101 Test Street`, keeps a separate billing address,
and freezes the final frontend inputs before clicking Place order. A fresh cart
read must agree with those inputs before submission is permitted.

After placement, a separate, uncached `guestOrderByToken` GraphQL query reads
the saved order. The test compares email, both addresses (including country,
region and telephone), shipping method, payment method code, the line items (SKU
and quantity) and grand total shown in the summary at the click, and the order
number.
It does not use confirmation-screen text or the placement response as the data
oracle. The guest token is used only to identify the order for readback.

The sandbox lists free shipping first and selects it by default. Shipping options
are disabled while an address save is in flight, so the scenario keeps clicking
flat rate until it stays selected. If the guard still refuses the cart, the
failure report names the failed checks (`differences`) and includes the cart
(`guardCart`) and the page's shipping options (`guardShipping`,
`shippingTimeline`).

Once the read-back passes, the spec offers only the `orderReadBack()` action.
`run.mjs` watches Bombadil's output for that action and stops the test early by
sending SIGINT to Bombadil's process group, which still leaves a complete trace.
A run therefore ends within seconds of verification instead of at the time
limit.

This mode runs Bombadil with `--exit-on-violation`. `savedOrderMatchesFrontend`
fails on any difference, `atMostOneIntegrityOrderEvent` on a second order event,
and `orderReadbackCompletes` unless the readback passes within 90 seconds.
`integrity.json` records the captured intent, fresh order and differing field
paths beside the trace. An incomplete scenario or missing readback fails the
runner even if the bounded Bombadil run otherwise exits successfully. No order
retry, real payment, cancellation or deletion is performed. This initial case
does not cover other shipping/payment methods, discounts, taxes or fault injection.

## Multi-run checkout fuzzing

```sh
npm run test:bombadil -- --scope checkout --allow-cart --fuzz
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --time-limit 30m --run-time-limit 45s
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --width 390 --height 844
```

This uses Bombadil's experimental native `browser fuzz` campaign, not one long
smoke test. Each run launches a fresh browser profile, seeds a new guest cart,
and fills a valid starting checkout. Exploration then varies email and shipping/
billing fields (empty, malformed, whitespace, punctuation, combining Unicode and
long inputs), region choices, terms and same-as-shipping toggles, repair actions,
and cart/checkout navigation. Action order is selected by Bombadil, so the input
corpus is finite but sequences are not a fixed script.

Campaigns run serially against the configured sandbox, for five minutes by
default, with 45-second individual runs. `--time-limit` caps the whole campaign
(up to 60 minutes); `--run-time-limit` caps each run (15 seconds to five minutes,
and no longer than the campaign) and is rejected without `--fuzz`.
Longer individual runs give debounced updates time to settle; more short runs
exercise fresh starting states. No fixed number of tests or coverage is promised.

**Campaigns never place orders.** `--allow-order` and `--verify-order-data` are
rejected with `--fuzz`. No generic clicks, keyboard submits or hosted payments
are generated. Place order clicks (`fuzzEmailThenPlaceOrder` and `fuzzCheckoutThenPlaceOrder`, below) happen
only while the probe's fetch wrapper is live on the page and answers every order
request (any GraphQL mutation naming `placeOrder`, `setPaymentMethodAndPlaceOrder`
or `placeNegotiableQuoteOrder`, or any GraphQL POST whose body it cannot read; queries
such as reCAPTCHA's `recaptchaFormConfig(formType: PLACE_ORDER)` pass) with a GraphQL error instead of sending
it, an offline payment method (check/money order, bank transfer, cash on delivery,
purchase order or free) is selected, and the button is the drop-in's `type="button"`
outside any form. Authentication and account creation happen only in the
`--customer new` seed below. Only `/cart` and `/checkout` navigation is permitted.
The separate opt-in smoke modes still support one order (guest only).
Guest carts, throwaway customers and synthetic address changes remain on the sandbox.

Shared console, exception, readiness and cart-consistency checks run throughout;
additional properties reject negative/nonfinite cart amounts
(`checkoutAmountsAreValid`), order attempts or order events
(`campaignNeverPlacesOrders`) and leaving the two allowed pages
(`campaignStaysInScope`). These are robustness checks,
not proof that every valid address persisted correctly or that invalid forms
could not be submitted. Persisted-order integrity is tested separately above.

Each campaign writes `trace-0.bin`, `trace-1.bin`, etc., plus `run.json`, `run.log`
and `summary.json` in its `.bombadil/` directory. The summary distinguishes runs,
captured states, generated mutation actions, unique field/value pairs and violation
reports. It also reports runs that reached/mutated checkout, fresh starting
states, and order attempts, so idle time is not presented as useful coverage.
Mutation actions count attempts, not confirmed changes or successful persistence.
Failure to reach any mutations, an unreadable trace, a nonfresh starting state,
or an observed order attempt fails the runner.
A final run may be cut short by the campaign deadline.
Inspect an individual trace with the printed command; reproduce it with
`browser test` and the same specification, viewport and `--allow-url` boundaries,
not `browser fuzz`.

### Swarm-style action subsets

```sh
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --swarm
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --swarm --swarm-profile fields
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --swarm --swarm-profile country-methods
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --swarm --swarm-profile navigation
```

`--swarm` lets Bombadil choose one profile per fresh browser run. The choice is a
named action in the trace and remains in sessionStorage across cart/checkout
navigation. `--swarm-profile` pins it for comparisons or diagnosis. `--swarm`
requires `--fuzz`; `--swarm-profile` requires `--swarm` and accepts `random`
(the default), `fields`, `country-methods` or `navigation`.
`swarmProfileStaysFixed` fails if a run's profile changes once chosen.

| Profile | Exploration after the unchanged valid checkout setup |
|---|---|
| `fields` | Field edits, edit-and-hold, region changes and valid-field repair |
| `country-methods` | Country/region and method selection, address-then-shipping-method races and repair |
| `navigation` | Same-as-shipping/terms/address-book toggles, cart/checkout navigation and repair |

Waits, safety properties and independent rejected-method readbacks remain active
in every profile. None generates Place order clicks, even blocked ones.
Without `--swarm`, the original mixed generator (including its blocked-order race
probes and weights) is unchanged.

`summary.json` groups runs by profile (`mixed` without `--swarm`) and adds observed UI transitions, observed
server-state transitions, distinct property/message violations and per-minute
rates. UI transitions compare visible fields, toggles, selected methods and
countries after preparation, within the same page. Server transitions compare
the cart/address data reported by responses, not independent reads and not proof
that a particular generated action persisted. Repeated snapshots or attempted
no-op edits do not count as changes. Rates use captured page-time intervals,
excluding unobserved navigation gaps; zero observed time gives a null rate.
Violations are deduplicated by property and message within each aggregate.

A pinned campaign requires an observed UI transition in that profile. A random
campaign requires one in **each** profile; missing profiles are incomplete, not
passing coverage, and the runner exits with `1` (unless already failing).
Random selection does not guarantee all three in a short
campaign: increase the time limit or run each pinned profile. All existing
fresh-browser, route, sandbox and no-order checks still apply; the mixed
generator's address/method race-coverage notice is skipped under `--swarm`.

Initial 45-second live samples exercised all three pinned profiles without order
attempts. `fields` reported unshown shipping-city/last-name rejections, and
`country-methods` reported an unshown "Region is required" rejection. `navigation`
completed without violations. These are bounded observations, not exhaustive
coverage or fixes for the underlying checkout feedback.

A longer serial comparison used `--time-limit 3m --run-time-limit 60s` for each
pinned profile (nine fresh runs, 314 attempted mutations, zero order attempts or
observed orders):

| Profile | Runs | Attempted mutations | UI / server transitions | Result |
|---|---:|---:|---:|---|
| `fields` | 3 | 148 | 139 / 36 | Unshown city rejections; one run also violated `placeOrderReflectsServer` |
| `country-methods` | 3 | 72 | 49 / 49 | Unshown required-region rejection |
| `navigation` | 3 | 94 | 10 / 40 | No violations observed |

All runs reached and changed checkout. The order-readiness finding compared an
enabled Place order button and client-valid visible address with older observed
server address values after over two seconds of GraphQL inactivity; it did not
submit an order and is not yet a reduced submission reproducer.
Local receipts, intentionally not committed: `.bombadil/2026-12-03T18-22-45-823Z-21448/`,
`.bombadil/2026-12-03T18-25-47-833Z-22313/`, and
`.bombadil/2026-12-03T18-28-49-708Z-23151/`, respectively.

#### Deterministic upstream feedback reproducer

```sh
node --test --test-name-pattern='upstream address setter' test/bombadil/checkout-fuzz-browser.test.mjs
```

This loopback-only browser fixture imports the installed checkout drop-in
(`@dropins/storefront-checkout` 3.5.0), initializes a synthetic cart, mounts its
real `ServerError` component and invokes its public `setAddressOnCart` helper.
The fixture responds to the resulting shipping mutation with each live-observed
validation message: `Region is required.`, `Invalid City.`, and
`"lastname" is required. Enter and try again.` No Commerce request or order is sent.

Expected behavior: rejected saves surface an actionable message, or expose a
rejection callback/promise so the integration can display one. Observed behavior:
the helper returns `undefined`, the request is rejected, and neither the shipping
form nor `ServerError` gains feedback. Both feedback properties fail after four
seconds. **The reproducer test passes by asserting this known failure**, not by
claiming the checkout UX is fixed. Update it when the upstream contract changes.

The fixture reduces the error-handling boundary, not the original country-change
sequence or the backend's address-validation rules: the rejection responses are
controlled, and the supplied address is deliberately otherwise ordinary. The
live trace remains necessary to investigate why a particular edit was rejected.
No drop-in files are patched and no replacement of the vendor's debounce or
pending-request bookkeeping is introduced.

**Every backend error must be shown to the shopper.** A `fetch` probe records each
GraphQL response with an `errors[]` body, each non-2xx GraphQL response and each
network failure, timestamped on arrival. A 100 ms in-page poller records when error
UI text *newly* appears: `.dropin-field__hint--error`, `.dropin-alert-banner`,
`.dropin-in-line-alert`, `[role="alert"]` or `.checkout__server-error`.
`backendErrorsAreShown` requires new error UI after every backend error within
four seconds, unless the shopper leaves the page or a later save of the same
operation succeeds first (the newer value replaced the rejected one).
Overlapping email-save and availability requests for the same email edit can share
one newly visible email-field error, even if it appears before the second response.
Editing the email again or showing unrelated feedback does not share that acknowledgment.
Other error UI already visible before the error does not count. Feedback anywhere on the page counts, so an unrelated
hint appearing at the same time can mask a silent error. A clean checkout load
returned no GraphQL errors (0 of 17 calls), so no backend error is exempt.

**Country-dependent address forms.** `fuzzCheckoutCountry` switches an offered
shipping or billing country with focus, input/change and blur events, then holds it
for 3.5 seconds. Focus matters: the account form uses it to revalidate country-dependent
required fields before saving. `addressFieldsFollowCountry`
requires the region control (select with exactly that country's regions, or free
text without regions), region requiredness, and postcode requiredness to match
Commerce's `countries`, `countries_with_required_region` and `optional_zip_countries`
within three seconds. No country rules are hardcoded. The probe observes the metadata
response; `readCheckoutCountryRules` reads the account API if it was loaded before
the probe. Hidden forms and countries without known metadata are inconclusive.
Browser regressions render the installed account AddressForm used by checkout and
switch both forms between US, Canada and Hong Kong using fixture metadata.

`addressErrorsAreShown` additionally requires a rejected shipping/billing save to
show newly visible feedback in that address form, or a global error containing the
backend message, within four seconds. An unrelated billing hint cannot acknowledge
a shipping rejection; hidden or pre-existing feedback cannot acknowledge either.
A later accepted save of the same operation supersedes the rejection, as above.
These checks concern the rendered form, not the backend address rules covered by Hegel.

`fuzzCheckoutFieldAndHold` sets a field and leaves it for four seconds, so the
debounced save and any error UI land before the next edit. Drop-ins also log
backend errors to the console as `FetchError: ...`; in campaigns these are judged
by `backendErrorsAreShown` instead of `noConsoleErrors`, but only when the probe
recorded a backend error on the same page in the previous ten seconds. Other
console errors still fail `noConsoleErrors`.

Violation reports for both feedback properties retain the operation, backend message,
page and response time of the rejection whose four-second obligation failed, even
after a late successful retry or newer rejection. For example:
`setShippingAddressOnCartAndUseAsBilling: "firstname" is required. Enter and try again.`
Older traces without that captured context keep their original generic failure rather
than guessing a cause from whichever errors remain at reporting time.

`billingFollowsShipping` checks that, while "same as shipping" is checked, the
billing address the server returns equals the shipping address within five
seconds. The server truth comes from address mutation responses that contain both
`billing_address` and `shipping_addresses` (the guest cart query returns only a
partial shipping address and is ignored). Names, street, city, postcode, region,
country and telephone are compared; company is excluded because the server mixes
`null` and `""`. The check is inconclusive, and passes, when no full addresses
have been seen yet or when the latest address save was rejected (that error is
judged by `backendErrorsAreShown`). In a five-minute live campaign, all 87
checked states with addresses had matching billing and shipping.

`fuzzCheckoutMethod` clicks a visible shipping or payment method radio, and the
purchase-order reference number is fuzzed like other fields. Two properties compare
these selections with the cart the server returns (any cart response counts):

- `selectedMethodsMatchServer`: the checked shipping and payment radios must match
  the saved `selected_shipping_method` and `selected_payment_method` within ten
  seconds (see below). Inconclusive while the latest method save is rejected, while the
  server has no selection and no full address has been saved on the page (a new
  cart pre-selects check/money order in the UI, but it can only be saved once an
  address is), and for purchase order without a reference number (the drop-in
  saves it only once one is entered and shows "Reference number is required").
- `summaryMatchesServer`: the order summary's Total and Shipping ("Free" counts as
  0) must match the cart's `grand_total` and selected shipping amount within five
  seconds. It compares the displayed total with `grand_total`, so stores that
  display totals excluding tax would need adjusting.
- `placeOrderReflectsServer`: whenever Place order is visible and enabled, the
  page must show exactly the server cart, with no grace window: each line's
  SKU (parent or configured variant), quantity and row total (any of excluding or
  including tax, before or after item discounts; struck-through prices are
  ignored), with no missing or extra lines, and the subtotal (excluding, including
  tax or after discount), shipping and total. Once no field has been edited for
  two seconds, the guest email and every visible address form that passes client
  validation must also equal the cart's email and addresses, field by field
  (whitespace runs and null/empty are equivalent; region selects compare the
  code). A form with an empty `aria-required` field is not judged, because the
  drop-in blocks Place order until it is filled. A hidden billing form billed to shipping must match the shipping form.
  It is judged only after GraphQL has been idle for two seconds, so drop-ins have
  time to render the latest response, and only against values a cart response
  on this page has reported. A field the server rejected without feedback
  (see the findings below) also fails this property: Place order would submit
  the previously saved value.
- `placeOrderUsesShownEmail`: `fuzzEmailThenPlaceOrder` types a client-valid guest
  email and clicks Place order 0, 0.5 or 3 seconds later, then holds until the order
  request is issued or the click's handling ends (the drop-in's spinner keeps a
  shopper from editing meanwhile). Every order request the
  page issues (always blocked, see above) must be issued with no guest email save
  awaiting its response, and with the cart email the latest response reported
  equal to the visible email. The drop-in saves the email on blur without a pending
  flag, so a click right after editing the email may race the save on the server.
  The campaign summary counts blocked Place order requests.
- `placeOrderUsesShownCheckout`: `fuzzCheckoutThenPlaceOrder` edits a shipping or
  billing street/city or selects a shipping or offline payment method, then
  clicks Place order 0, 0.5 or 3 seconds later if the safety guard still permits it.
  At each blocked request, visible valid address fields and selected methods are
  compared with the latest applicable cart responses received before the request.
  A shipping/billing address or shipping/payment method save still in flight
  also fails: it could race the order. The comparison is inconclusive where no
  full address or method was reported on that page. Payment is not compared with
  the preceding cart when the order mutation itself sets the payment method.
  This uses observed responses, not an independent read of backend state; a
  response received before the request is not proof of the server state at that
  instant. The summary counts blocked race requests by edit type and indicates
  how many had address or method data to compare. A type with zero blocked
  requests is inconclusive, even if the campaign exits cleanly.
- `rejectedMethodsMatchFreshCart`: after a rejected shipping/payment method save,
  a low-level, uncached `BombadilRejectedMethodCart` query independently reads the
  guest cart or `customerCart` from Commerce. The offered shipping methods, checked
  shipping/payment selections, Shipping amount and Total must agree with that read.
  A checked shipping method must also still be available. There is no rejected-save
  exemption and no fallback to the page's stale cart responses or drop-in cache.
- `rejectedMethodReadbackCompletes`: the independent check must complete within
  20 seconds; failed, incomplete or unsettled reads are failures, not passing coverage.
  The read action has a 15-second deadline. Campaign mutations/navigation pause
  while checking, pending saves and debounces settle first, and any read overlapping
  a further input change or page request is discarded and repeated within the deadline.
  These checks start after the initial checkout preparation.

`fuzzAddressThenShippingMethod` edits a shipping street/city and clicks an offered,
enabled shipping method 0, 0.5 or 3 seconds later. It re-queries the radio after the
delay; it never enables or forces a disabled method, and it never clicks Place order.
This complements the existing country action and exposes method choices made while
address updates are pending. Traces record the address saves outstanding at the click.
The campaign summary counts these clicks separately from order races and counts
successful independent rejected-method checks. Zero fresh checks means the campaign
did not cover the rejected-method invariant, even if it exits cleanly.
Each check retains the fresh available methods and selected methods/amounts alongside
the visible checkout values, so a mismatch can be investigated without the page cache.

A five-minute live campaign with free/flat-rate shipping and four offline payment
methods clicked every method and found no mismatches (67 states with a saved
payment method to compare, 383 summary states). A four-minute guest campaign
judged the summary part of `placeOrderReflectsServer` in 37 states without
violations.

### Registered customers and virtual carts

```sh
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --customer new
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --sku <virtual-sku>
```

`--customer new` (default `guest`) makes each run create a throwaway customer
`bombadil+<time>-<random>@example.invalid` on `/cart`, with a random password that
never leaves the browser. Bombadil picks 0, 1 or 2 saved addresses (Austin as the
default, Dallas). The seed signs in, records the address book as the run's
baseline and reloads. Bombadil may abandon a slow custom action while its promise
keeps running (concurrent retries once created duplicate addresses), so the setup
runs once in the page under a sessionStorage lock; a failed setup is retried up to
three times with the same account and address count. The product is added only
once the customer cart id is known (an earlier add-to-cart tried to create a guest
cart and was rejected with "Use `Query.customerCart` for logged in customer").
Accounts accumulate on the sandbox.
`--sku` (default `ADB150`) chooses the seeded product. Both options require
`--scope checkout` and reject `--allow-order`. `--customer` also accepts
`signin` and `signout`: single-run scenarios (below) that reject `--fuzz`.

Saved-address radios (`selectedShippingAddress`, `selectedBillingAddress`, value
`0` = new address) are clicked like methods, and the forms' "save in address book"
checkboxes are toggled. Additional properties:

- `signedInCheckoutHasNoEmail`: a signed-in checkout shows no guest email field.
- `shippingStepMatchesCart`: the shipping step is shown exactly when the server
  cart's `is_virtual` is false, within five seconds.
- `savedAddressesAreOffered`: the saved-address radios offer exactly the
  customer's address book ids (shipping skipped for virtual carts).
- `selectedSavedAddressIsUsed`: the selected saved shipping address (and billing,
  when not billed to shipping) equals the server cart address within five seconds.
  Inconclusive without addresses or book, or after a rejected address save.
- `addressBookIsUnchanged`: Commerce writes the address book only when an order is
  placed, so the book seen on the page must equal the seed baseline.
- `saveInAddressBookIsSent`: each address mutation's `save_in_address_book` equals
  the form's checkbox. Toggles in the last 1.5 s are ignored: the drop-in debounces
  saves by about a second and sends a snapshot of the last *valid* form, so a toggle
  made while the form is invalid can follow a save that still carries the old value.

`selectedMethodsMatchServer` allows ten seconds in every campaign because a registered checkout
chains address, billing, shipping and payment saves; the server confirmed a
pre-selected payment 5.6 s after the address in one live run.

A five-minute live `--customer new` campaign ran 7 runs (0, 1 and 2 addresses
seeded); all 7 reached checkout, with 166 mutations (including "new address" and
save-in-address-book toggles), and found no violations. Earlier campaigns also
switched between saved addresses without violations.

Virtual carts were verified with `--sku virtual1` (`is_virtual: true`). Checkout
shows only contact details, payment methods and a billing form: no shipping form,
shipping methods or "same as shipping" checkbox, and no shipping line in the
summary. A five-minute `--customer new --sku virtual1` campaign (7 runs, seeds of
0, 1 and 2 addresses, 102 mutations) was clean. The guest `--sku virtual1`
campaign (7 runs, 229 mutations) failed only `backendErrorsAreShown`: billing
saves rejected by the server are not shown (see Observed findings).

Run live campaigns one at a time: they share one browser. Output directories are
suffixed with the process id so concurrent runs cannot share a directory.

Each first violation in `summary.json` includes the last five field edits
(`recentInputs`) and a `diagnostics` snapshot: path, ready state, time since page
start, header/cart/checkout block status, checkout element count, completed and
failed GraphQL calls, slowest GraphQL duration, and in-flight/failed `fetch`
calls. The `fetch` probe is installed after the first snapshot of each page, so
it can miss requests issued earlier.

## Discount-code integrity at checkout

```sh
npm run test:bombadil -- --scope checkout --allow-cart --coupon-code 10-OFF --time-limit 2m --height 1800
```

This single-run guest scenario seeds three `ADB150` items and uses the installed
checkout coupon accordion, input, Apply button and remove button. Supply an
existing valid sandbox code with `--coupon-code` (letters, digits, `_` or `-`, up
to 50 characters); the scenario never creates or
modifies promotions. It requires the code to add a monetary discount, removes
it, then submits a random nonexistent code.

- `couponCheckoutMatchesCommerce`: after each settled action, displayed coupon
  tags, discount, shipping amount/methods, payment and grand total must match a
  fresh independent Commerce read. Still-eligible shipping/payment selections
  must survive. Removal restores the baseline discount; a rejected code must
  leave the independent cart's coupon/discount/total/method snapshot unchanged
  and show new feedback inside the coupon form within four seconds of its
  observed rejection.
- `couponScenarioCompletes`: all stages must finish within two minutes. The
  runner also requires `apply`, `remove` and `reject` checks in `coupon.json`,
  including an actual rejected response and visible feedback. Missing or
  ineffective valid codes, failed reads and short/incomplete runs cannot pass.

The `BombadilCouponCart` query uses low-level GraphQL with `cache: 'no-store'`;
it never updates the drop-in cache or the probe's page-cart observations.
Reads wait for quiet saves/input, discard results overlapped by updates or
cart/auth changes, and allow at most 15 seconds for each comparison to converge.
Failures retain the last stable cart, shown values and differences.
Coupon requests are classified by their mutation field, including anonymous
mutations whose default arguments confuse operation-name heuristics.

The scenario runs in a fresh Bombadil session, checks the **effective runtime
core endpoint** against the locally served sandbox configuration before cart
setup, and records the endpoint in `coupon.json`. A matching `/config.json` alone
is insufficient: the storefront caches configuration in session storage for two
hours and can otherwise keep an older core-endpoint override. Setup rejects
fuzzing, customer modes, alternate SKUs, payment-transition mode and order
opt-ins. The scenario never clicks Place order; the shared fetch guard blocks
order requests.

The live configured-sandbox run applied `10-OFF` to a $30 cart: a $3 discount and
$27 total. Removal restored $30, and the random invalid code showed a scoped
error without changing the cart, free shipping or check/money-order selection.
All three independent comparisons matched; no orders were attempted or placed.
Final trace, `coupon.json`, summary and screenshots:
`.bombadil/2026-12-03T17-21-47-320Z-7829/` (217 states; ignored, local only).
Controlled browser fixtures additionally detect phantom discounts and hidden
rejections. This does not cover coupon expiry/usage limits, stacking, tax
jurisdictions or an order submitted with a discount.

## Payment selection after checkout updates

```sh
npm run test:bombadil -- --scope checkout --allow-cart --payment-transitions --time-limit 2m
```

This single-run guest scenario seeds three `ADB150` items ($30 in the current
sandbox) so that both free and flat-rate shipping are available. It selects a
visible, enabled offline payment through its radio, switches to a different
shipping method, then changes the shipping country to Madagascar. Each stage
requires independent Commerce confirmation: clicking a control alone is not
coverage. Purchase Order is excluded because it requires a reference before
saving; this scenario targets auto-saving offline methods, not payment forms.

- `paymentSelectionSurvivesUpdates`: the settled UI payment must equal the
  independent cart's `selected_payment_method` and belong to its
  `available_payment_methods`. A still-eligible choice must remain selected and
  enabled. If it becomes ineligible, checkout must clear it and disable Place
  order until a new eligible selection is made, not silently choose another.
- `paymentScenarioCompletes`: all three stages must finish within two minutes.
  The runner requires `selection`, `shipping` and `country` checks in
  `payment.json`; short runs, missing alternate shipping, failed reads and changes
  that never persist cannot count as passing coverage.

`BombadilPaymentCart` uses low-level GraphQL with `cache: 'no-store'`, bypassing
both the drop-in cache and the probe's page-cart observations. Reads wait for
quiet saves and input, discard results overlapped by updates or cart/auth
identity changes, and have a 15-second deadline. Comparisons allow checkout to
converge; failures retain a fresh cart and visible selection for diagnosis.
The scenario never clicks Place order, and the shared fetch guard blocks order
requests. It rejects fuzzing, customer modes, alternate SKUs, `--coupon-code` and
order opt-ins.

The live sandbox run completed all three stages over 215 states with no
violations: Bank Transfer stayed selected in the UI and Commerce after switching
from free shipping ($30 total) to flat rate ($15 shipping, $45 total), then
changing US to MG. Bank Transfer remained eligible throughout. **No live
payment-eligibility loss occurred**; deterministic browser fixtures cover both
clearing/blocking an unavailable choice and detecting stale payment UI.
No orders were attempted or placed. Trace and report:
`.bombadil/2026-12-03T16-06-26-455Z-88884/` (ignored, local only).

## Checkout sign-in form

```sh
npm run test:bombadil -- --scope checkout --allow-cart --customer signin --time-limit 2m
```

This single-run, no-order scenario exercises the checkout **Sign in** link and the
installed AuthCombine dialog, including its real email/password inputs and submit
button. SDK authentication is used only to set up a throwaway customer with one
saved address and a customer cart. The scenario signs out, creates a guest cart,
and fills guest checkout before testing the actual sign-in UI:

- `cancelledSignInPreservesCheckout`: entering credentials and closing the dialog
  must leave usable guest checkout, its entered fields, cart identity and fresh
  backend line quantities unchanged.
- `rejectedSignInPreservesCheckout`: an observed rejected credential request must
  produce new visible feedback inside the sign-in dialog within four seconds.
  Closing it must leave the same guest checkout and cart, without authentication.
- `signedInCheckoutMatchesCustomerCart`: valid credentials must close the dialog,
  remove the guest email field and expose Sign Out. Independent Commerce reads
  verify the authenticated customer's identity, saved-address choices, the sum of
  customer and guest line quantities (including variants/options), offered and
  selected shipping methods, payment selection, Shipping and Total.
- `signInScenarioCompletes`: the scenario must reach its final check within two
  minutes. The runner also requires all three completed checks: a short run or a
  missing/failed independent read cannot count as passing coverage.

The `BombadilSignInCart` queries use low-level GraphQL with `cache: 'no-store'`;
they do not update the drop-in cache or the probe's page-observed cart. Reads
overlapping page requests, input changes or cart-owner changes are retried under
a deadline. Sign-in field actions wait for the real password input's debounced
controlled value before blurring/submitting. Merge baselines are persisted before
the valid submission, so a checkout reload resumes verification without submitting
credentials again.

`signin.json` records completed checks and differences beside the trace. Order
requests are blocked throughout (`campaignNeverPlacesOrders`); `--allow-order` and
`--fuzz` are forbidden. Unlike the other checkout specifications, this one does not
export `noConsoleErrors`.
Only synthetic accounts are used. Their random password remains in browser
sessionStorage until successful UI sign-in; keep traces and storage local.
No real-payment, MFA, CAPTCHA-challenge, cross-tab or ambiguous-order retry
coverage is implied.

Live sandbox validation completed all three paths with no differences: cancellation
and an actual rejected login preserved guest checkout; valid UI sign-in merged one
customer item and one guest item into quantity two, with $10 Shipping and $30 Total
matching independent Commerce reads. No orders were attempted or placed.

## Checkout sign-out

```sh
npm run test:bombadil -- --scope checkout --allow-cart --customer signout --time-limit 3m
```

A single run (no `--fuzz`, no orders), using `checkout-signout-specification.mjs`.
It creates a throwaway customer with one saved address, adds the product to the
customer cart and opens checkout. Bombadil may choose "Use a different address"
and type a distinctive private address (`privateAddress` in `checkout-policy.mjs`)
before clicking "Sign Out". Before the click it records the customer's values:
email, saved address street, the typed address and the wishlist `sharing_code`.
Saved street values are retained separately from the normalized address-book
comparison keys. Clicking the link records a sign-out request, not completion:
privacy checks start only after the auth cookie is gone, the Sign Out link is
absent, and either the cart redirect or guest email field is present.
After the sign-out redirect it adds the product to a new guest cart and opens the
guest checkout. It then signs back in and compares fresh backend cart reads from
before sign-out, before sign-in and after the guest cart merges. Quantities must
match the sum for each product and variant (including configurable options).
The random test password is kept in sessionStorage until sign-in; keep traces
and browser storage local. Properties:

- `signOutLeavesNoCustomerData`: after sign-out, no recorded value appears in
  sessionStorage or localStorage (except the test's own `bombadil-` keys), cookies,
  form fields or page text (case-insensitive, URL-encoded copies included).
- `signOutEndsSession`: the auth cookie is gone within ten seconds of the request,
  even when logout never reaches the completed state.
- `signedOutCheckoutIsGuest`: a checkout reached after sign-out shows the guest
  email field and no Sign Out link within 20 seconds.
- `signOutPreservesCustomerCart`: the merged cart contains exactly the customer
  and guest lines and quantities, allowing five seconds for convergence. Failed
  or incomplete backend reads are reported as inconclusive, not cart mismatches.

The runner writes the last report to `signout.json` and lists where data was left.
It exits with `1` if sign-out or the cart comparison did not complete (unless
there is a violation). A live run verified the merge of one customer and one
guest item; `signOutLeavesNoCustomerData` still failed (see Observed findings).

## Scope and properties

In the default storefront scope, navigation is restricted to local search, cart and two known simple-product
pages. Action generators explicitly select gallery, facet, pagination and
mini-cart controls; the opt-in specification adds PDP add-to-cart and cart
remove/quantity controls. The storefront and cart specifications export no generic
clicks, text input, form submission, wishlist, authentication, checkout, order or
payment actions; those exist only in the PDP and checkout scopes described above
(`--keyboard` adds only its own key presses and, in the cart scope, the keyboard
test item).
This is an action allowlist, not a network firewall: the site still makes its
normal backend requests.

The pilot checks uncaught exceptions, unhandled rejections, console errors
(`noUncaughtExceptions`, `noUnhandledPromiseRejections`, `noConsoleErrors`),
the allowed pages (`staysWithinPilot`; `staysOnCart` in the cart scope),
page readiness within 15 seconds (`pageBecomesUsable`), cached cart
item/quantity consistency within three seconds (`cartCacheIsConsistent`), and
header badge agreement within five seconds (`cartBadgeEventuallyAgrees`). Other
scopes reuse the cache and badge checks. The badge is only
compared while visible (the header hides it on `/checkout`). Measured locally,
the badge appears 1.4–2.0 s after load, once the cart GraphQL refetch completes;
under Bombadil instrumentation mismatches of 2.7–3.3 s were observed and then
settled. Malformed cache
JSON still fails immediately; optimistic item/quantity updates may settle within
the three-second window. Search navigation includes percent
encoding, empty results, filters, sorting and malformed pagination. Cart
quantities are kept small; totals/tax arithmetic and checkout are not covered in
this scope.
HTTP-error defaults are deliberately omitted because optional third-party
resources can fail independently of storefront correctness.

`npm run test:bombadil:checks` also runs isolated browser fixtures to verify that
temporary cache mismatches pass while persistent mismatches and malformed JSON
fail. A multi-run checkout fixture also checks real trace input diversity and
guards against form submissions. Backend-feedback fixtures serve a local GraphQL
error and check that silence, or only pre-existing error UI, fails only
`backendErrorsAreShown`, while newly shown feedback, or a later accepted save of the
same operation, passes. Billing fixtures check that a checked box with a different
billing address fails only `billingFollowsShipping`, while matching addresses or
an unchecked box pass. Registered fixtures check that a different cart address, a
changed address book, a dropped save flag, or a shipping form on a virtual cart
each fail only their property. Further fixtures cover country-dependent address
forms, rejected-method readback, order-request races, the upstream address-setter
reproducer, swarm profile/report accounting, keyboard modal contracts, and the
sign-out, sign-in, payment-transition and coupon scenarios. These fixtures do not
contact Commerce.

## Known console errors

`console-policy.mjs` contains an exact-message allowlist for known console errors.
Currently it ignores only:

```text
SyntaxError: Unexpected token 'b', "below-product" is not valid JSON
Configuration could not be loaded.
```

The configuration message is expected when reCAPTCHA is not set up.

Messages use the same formatting as Bombadil's default console property: the
first line of each string argument (without its stack trace), with arguments
joined by spaces. All other console errors still fail `noConsoleErrors`.
Uncaught-exception and unhandled-rejection checks remain unchanged. Remove the
relevant allowlist entry when the underlying issue is fixed or configured.

## Findings and traces

Violations do not stop exploration early, except with `--verify-order-data`,
which passes `--exit-on-violation`. Exit code `2` means properties failed (or a
scenario report recorded differences); `1` means a runner/tool error or
incomplete coverage. A clean bounded run is not proof of correctness.

Every run writes `run.json`, `run.log` and `trace.bin` (campaigns:
`trace-<n>.bin` and `summary.json`) into a unique, gitignored
`.bombadil/` directory, plus `pdp-cart.json`, `integrity.json`, `coupon.json`,
`payment.json`, `signin.json`, `signout.json` or `keyboard.json` for the matching mode. Traces can contain cart identifiers and screenshots:
keep them local and do not commit them. Test code is excluded from EDS delivery.
The runner prints the inspect command.

For reproduction, use the arguments recorded in `run.json`, replacing
`--time-limit` with `--reproduce /absolute/path/to/trace.bin` and choosing a new
`--output-path`. Preserve the specification, viewport and `--allow-url` options.
Reproduction against a live backend is best-effort, not deterministic.

### Observed findings (sandbox, not yet fixed)

- Shipping phone `abc` is rejected by the server, but the field shows no error
  (also found by a live campaign).
- A whitespace-only shipping first name (`" "`) passes client validation and is
  rejected by `setShippingAddressOnCartAndUseAsBilling` with `"firstname" is
  required`, but no error is shown.
- Whitespace-only city or street are likewise rejected (`"city" is required`,
  `"street" is required`) with no error shown (live campaign; not yet
  confirmed manually).
- On a virtual cart the billing form behaves the same way: `setBillingAddressOnCart`
  rejects phone `abc`, a whitespace-only city, or a 128-character city
  ("Invalid City. Please use letters, numbers, spaces…") and nothing is shown
  (live campaign; all three confirmed manually).
- An email with a 65-character local part is rejected by the server; the field
  shows the generic "We were unable to save your changes. Please try again later."
- Once in a 30-minute campaign, the checkout form did not render for about
  36 seconds (HTTP 200, no console errors). Not reproduced on replay; the new
  `diagnostics` fields are intended to classify the next occurrence.
- `placeOrderReflectsServer` (4-minute guest campaign, 2 of 4 runs): after the
  server rejects an edit, the page keeps showing the rejected value and Place
  order stays enabled, so clicking it would order with the previously saved
  value. Seen for a 65-character email local part (the cart kept
  `bombadil-checkout@example.invalid` while the field showed the new address,
  even though a generic error was displayed) and for whitespace-only city and
  street (the cart kept `Café` and `100 Test Street`, with no error shown).
- `placeOrderUsesShownEmail` (4-minute guest campaign, 2 of 4 runs): Place order
  does not wait for the guest email save. Unlike addresses, whose
  `isSetAddressRequestPending` disables Place order, the email is saved on blur
  with no pending flag. A click right after typing `bombadil@example.invalid`
  issued `placeOrder` about 1 s later while
  `setGuestEmail` was still in flight; the cart still held
  `bombadil-checkout@example.invalid`, and the email save's response arrived 26 ms
  after the order request left. In other clicks the save happened to finish
  first. Separately, a 65-character email local part passes client validation,
  the server rejects it ("Invalid email format"), and Place order still issues the
  order with the previously saved email.
- Product page option race (drop-in, low severity; `addToCartMatchesShownSelection`
  `nothingAdded`, 3-minute `--scope pdp` run). When two option changes land
  within about 50 ms, the product drop-in's `pdp/data`/`pdp/valid` updates can
  arrive out of order and the older one wins. Choosing Size M then clearing Size
  leaves "Choose an option" shown with Add to Cart enabled; clicking it adds
  nothing and shows no message, because `isProductConfigurationValid()` is false.
  The reverse also happens: choosing Red then S quickly can leave Add to Cart
  disabled for a complete in-stock selection (2 of 7 manual tries). Not
  reproducible by hand; this console snippet on the product page shows it in
  about 9 of 10 tries (expect Size "Choose an option" with disabled `false`):

  ```js
  (async () => {
    const set = (name, label) => {
      const s = document.querySelector(`.product-details select[name="${name}"]`);
      s.value = [...s.options].find((o) => (label ? o.textContent.trim() === label : !o.value)).value;
      s.dispatchEvent(new Event('change', { bubbles: true }));
    };
    set('color', 'Blue'); await new Promise((r) => setTimeout(r, 1500));
    set('size', 'S'); await new Promise((r) => setTimeout(r, 1500));
    set('size', 'M'); set('size', '');
    await new Promise((r) => setTimeout(r, 2500));
    console.log('Size:', document.querySelector('select[name="size"]').selectedOptions[0].textContent,
      '| Add to Cart disabled:', document.querySelector('.product-details__buttons__add-to-cart button').disabled);
  })();
  ```
- Stale cart after a failed add (`cartCacheMatchesBackendAfterAdd`, 3-minute
  `--scope pdp` run, no fault injected; also seen manually with an injected lost
  response). When the `addProductsToCart` request reaches the server but the
  browser gets `Failed to fetch`, the product page shows the error alert while
  the backend cart already holds the item (Blue/S × 1). The cart drop-in cache,
  badge and mini cart keep the old count (0) until a reload, and a retry adds a
  second unit. The `catch` in `blocks/product-details/product-details.js` only
  renders the alert and never re-reads the cart. Reproduce with
  `--scope pdp --allow-cart --faults`, whose `lostResponse` fault forces this case.
- Customer address survives sign-out (manual probe on `/checkout`; caught by
  `signOutLeavesNoCustomerData`, `--customer signout`). A signed-in customer
  chooses "Use a different address" and types a new shipping address. The
  checkout stores the form in sessionStorage `selectedShippingAddress_addressData`
  (and `selectedBillingAddress_addressData`). "Sign Out" revokes the token,
  removes the auth and cart cookies and redirects to `/cart`, but leaves both keys
  in place. The next guest checkout in the same tab is prefilled with the
  customer's typed name, street, city, postcode, region and phone. The keys are
  removed only when an order is placed (`commerce-checkout.js`), not on sign-out
  (`onSignOutClick` in `containers.js`). The customer's wishlist cache
  (`DROPIN__WISHLIST__WISHLIST__DATA`, with its id and `sharing_code`) also stays
  in sessionStorage. Signing back in shows the customer cart with the guest cart
  merged into it, as expected. Confirmed by a 3-minute `--customer signout` run:
  name, street, city and phone in `selectedShippingAddress_addressData` and in the
  guest shipping fields, and the sharing code in the wishlist cache.
