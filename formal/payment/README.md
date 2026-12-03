# Payment protocol: local Lean experiment

This garage-week experiment specifies a conservative payment/order submission
policy in Lean 4 and compares selected behaviors with the storefront's existing
checkout callback and installed Payment Services drop-in. The default tests are
fully offline. An opt-in suite executes a hash-pinned external Adobe SDK against
synthetic GraphQL and PayPal boundaries; a separate browser probe contacts the
configured store with financial operations blocked. No Antithesis product is
required, and production checkout code is unchanged.

## Run

Use Node.js 22+ and the Lean version pinned in `lean-toolchain`. With
[Lean installed](https://lean-lang.org/install/), Lake selects that version.
An optional worktree-local toolchain at `.toolchain/bin/` takes precedence; this
worktree already has that toolchain installed.

```sh
cd formal/payment
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run lint
npm run demo
npm run test:dropin
```

Optional external-SDK characterization:

```sh
npm run test:sdk
```

This downloads the reviewed Adobe SDK if absent, verifies its SHA-256, and caches
it in ignored `.artifacts/`. The cases then run without Commerce or PayPal network
access. Changed SDK bytes fail closed until the new source is reviewed.

`npm test` builds all proofs and the native reference executable (`Main.lean`),
prints the audited theorems' axiom dependencies (`ProofAudit.lean`), and runs the
Node/Hegel tests in `test/*.test.mjs` (including the drop-in tests that
`npm run test:dropin` runs alone). The build treats Lean
warnings, including unfinished `sorry` proofs, as errors. No Mathlib dependency
is needed. The audited theorems use only Lean's standard axioms (`propext`,
`Quot.sound`, and `Classical.choice` for the `Cart`, `Composed` and
`Settlement.at_most_one_order` theorems and `placed_matches`); no
application-specific axioms are introduced.

To send a synthetic trace directly to the reference executable:

```sh
printf '%s\n' '["submit","payment-timeout:1","submit"]' \
  | .lake/build/bin/payment-model
```

Output contains the initial state and a state after every event. This trace
remains `payment-unknown` with one payment request: retrying the button does not
repeat the uncertain operation.

## Protocol and assumptions

The model (`Payment/Model.lean`) covers **one logical checkout**, with a fixed
cart and payment method:

```text
ready -> paying -> prepared -> ordering -> confirmed
           |          ^  |         |
     payment-unknown  |  |    order-unknown
                      |  v         |
                   revalidating <--+ (order no-effect)
```

`submit` and `place-order` emit requests only from `ready` and `prepared`,
respectively. Request counters also serve as monotonically increasing IDs.
All result/reconciliation events carry an ID; results for old IDs are ignored.
Payment preparation success is not a claim that funds were captured or settled.
In Payment Services, funds move server-side during `placeOrder`, not during
preparation (see [Provider contract evidence](#provider-contract-evidence)).

The environment supplies:

| Event | Required meaning |
| --- | --- |
| `payment-ok:N` / `order-ok:N` | Authoritative success for request N. May arrive after a timeout. |
| `payment-timeout:N` / `order-timeout:N` | Outcome unknown, not evidence that the operation failed. |
| `payment-no-effect:N` / `order-no-effect:N` | Definitive failure before any relevant side effect, not a generic exception. |
| `reconcile-payment-ok:N` / `reconcile-order-ok:N` | Authoritative lookup confirms success while outcome is unknown. |
| `reconcile-payment-no-effect:N` / `reconcile-order-no-effect:N` | Authoritative lookup guarantees no effect occurred or can still occur for N. |
| `payment-valid:N` | Authoritative payment-order lookup (`getPaymentOrder`) confirms preparation N is still usable. |
| `payment-voided:N` | Authoritative lookup shows preparation N expired or was voided and can no longer be used. |
| `order-cart-inactive:N` | `placeOrder` N returned `CART_NOT_ACTIVE`: an order already exists for the cart. |

Only definitive no-effect evidence permits a new request. After an order
no-effect, the existing payment preparation is **not** assumed reusable: the
checkout enters `revalidating` and needs `payment-valid` (reuse) or
`payment-voided` (prepare again). `CART_NOT_ACTIVE` is evidence of an existing
order and confirms the logical checkout; it never counts as no-effect. These are
**contracts to establish with the SDK/backend/provider**, not guarantees inferred
from an HTTP status or implemented by this experiment. Consistent, truthful
reconciliation is assumed; a stale "not found" response is insufficient.

An unrecognized event name or malformed request ID fails the executable.
A recognized event that is not enabled in the current state is a no-op.

## What is proved

`Payment/Proofs.lean` establishes an inductive invariant for **every finite event
trace**, not just the generated examples:

- Payment requests never exceed definitive payment no-effects plus voided
  preparations plus one.
- Order requests never exceed definitive order no-effects plus one.
- An unaccounted order request requires successful payment preparation.
- Repeated submit/order events are idempotent while processing the same attempt.
- Unknown payment/order outcomes block resubmission.
- Stale success IDs cannot complete a newer request.
- Confirmation is terminal for this logical checkout.
- After an order no-effect, neither order nor payment can be resubmitted until a
  payment-order lookup; the preparation is not silently reused.
- `CART_NOT_ACTIVE` does not increase no-effect accounting and permits no retry.

`Payment/Cart.lean` separately models Magento's server-side `placeOrder` for one
cart (nonblocking per-cart mutex, active-quote check, order submission, quote
deactivation) under arbitrary concurrent request IDs. It proves:

- Without a crash that releases the mutex after placement but before
  deactivation, a cart has at most one order, however often or concurrently
  `placeOrder` is retried.
- Under the same condition, an inactive cart implies an order exists, which
  justifies treating `CART_NOT_ACTIVE` as an existing effect.

A counterexample shows that releasing the mutex after placement without
deactivating the cart permits a second order.

`Payment/Composed.lean` composes a **retry policy** with that server model: after
an unknown order outcome, the client may resend `placeOrder` for the same cart and
payment preparation. Client responses are constrained by server state (`order-ok`
only for the request that placed the order; `CART_NOT_ACTIVE` only for an inactive
cart), order no-effect evidence is not used, and crashes are excluded. It proves:

- Any number of retries, interleaved arbitrarily with server processing, places
  at most one order.
- A confirmed checkout implies the order exists.
- Once an order exists, there is exactly one unreleased payment preparation and
  payment cannot be prepared again.
- `CART_NOT_ACTIVE` resolves an unknown order outcome to confirmed.

A concrete trace shows a retry rejected by the held mutex, followed by a retry
answered with `CART_NOT_ACTIVE`. This replaces negative order reconciliation,
which guests cannot perform, with a server-enforced guard. Each retry may still
reach Payment Services authorization; see `Payment/Settlement.lean` below.

`Payment/Settlement.lean` models the payment effect of server-side `placeOrder`
attempts on one cart and one PayPal order, in Authorize or Authorize and Capture
mode. An attempt may fail after paying and release the mutex. A repeated payment
operation gets PayPal's already-authorized/captured answer instead of a second
effect; whether Payment Services then creates the order (`acceptsExisting`) is
undocumented, so it is a parameter. It proves:

- At most one order per cart in every configuration.
- Authorize mode never captures, and an authorization left without an order can
  be voided once no attempt is running (Adobe's auto-void).
- In Authorize and Capture mode, if Payment Services rejects the already-captured
  answer, a capture left without an order is **permanent**: no sequence of
  retries creates the order or releases the funds.

Concrete examples show the stranded capture, the same retry succeeding when
`acceptsExisting` holds, and the Authorize-mode void.

The accounting inequalities allow a new request after authoritative no-effect
evidence. They do **not** mean "only one request ever" or independently prove
"at most one charge." Translating request accounting into financial side-effect
safety needs the external contracts above, plus provider/backend guarantees.

`Payment/Scenarios.lean` exercises concrete traces and proves a counterexample
for a weakened policy: resetting to `ready` on a payment timeout permits another
unaccounted payment request. A second counterexample shows that treating
`CART_NOT_ACTIVE` as no-effect permits a second order request for the cart.

## Checkout: bill to shipping address

`Payment/BillToShipping.lean` is a small checkout-only model, independent of payments.
It is the Lean counterpart of the Bombadil property `billingFollowsShipping`
(`test/bombadil/checkout-policy.mjs`). It is modeled on the checkout drop-in's
`BillToShippingAddress` container and `setShippingAddress` API:

- Checking the box sets component state and sends
  `setBillingAddressOnCart(same_as_shipping: true)`. A failure unchecks the box.
- The `isBillToShipping` checkout value is published by an effect after render.
- A shipping save reads that published value. When it is true, the save sends
  `setShippingAddressOnCartAndUseAsBilling`; otherwise it sends shipping only.
- Updates run in order through one queue. The server's `same_as_shipping`
  copies the shipping address when it processes the request.

`atomic_publish_billing_follows_shipping` proves the following. If the published
value always changes in the same step as the checkbox, then billing equals shipping
whenever the box is checked and the queue is empty. This holds for every event
sequence that contains no partially applied combined mutation.

Three examples, each checked by `decide`, show what the assumptions buy:

- **Effect lag.** This is the real ordering, where publishing happens after render.
  The trace is: re-check the box, then save shipping before the effect runs. The
  save goes out as shipping-only after the billing copy, so the box ends up checked
  and the queue empty, but billing keeps the old address.
- **Same trace, atomic publication.** The address stays in sync.
- **Partial failure.** A combined request whose billing half fails also leaves the
  box checked and out of sync.

### Browser reproduction

`npm run probe:billing` runs the trace against the real drop-in. It uses a local
server on port 3107 (override with `PAYMENT_PROBE_ORIGIN`, which must be localhost),
creates a new real guest cart on each run, and blocks payment and order writes
(`createPaymentOrder`, `placeOrder`, `createVaultCard`, `capturePayment`). It prints
a JSON report and saves `billing-control.png`, `billing-race.png` and
`billing-place-order.png` screenshots in ignored `.artifacts/browser/`.

**API-driven race.** With the box unticked, the probe ticks it and calls the
drop-in's `setShippingAddress` in the same task. The published `isBillToShipping`
was still `false` when the save read it, and it flipped to `true` about 6 ms later.
So the save went out shipping-only. The outcome depends on server timing:

| Billing copy | Result |
| --- | --- |
| Rejected by the server ("shipping address has not been set") | Box unticked, error "We were unable to save your changes. Please try again later.", empty billing form, cart billing stale |
| Finishes first | **Box stays ticked, no error, billing form hidden, cart billing ≠ shipping** — the silent state the model predicted, and a `billingFollowsShipping` violation |

Recent runs mostly produced the silent state. The drop-in sends checkout updates one
at a time, so the two requests never overlap; why the server sometimes rejects the
billing copy is still unknown. A 500 ms gap between tick and save usually syncs.

**UI-driven race.** With a controlled clock, the probe types a new city and ticks
the box 10 ms before the shipping form's one-second save fires. It can't: the drop-in
disables the checkbox from the first keystroke until the save finishes, so the tick
is ignored. Ticking first and then typing is also safe, because the save happens one
second later, long after publication. In that run the box stayed unticked with an
empty billing form, and Place Order did not send `placeOrder`.

**Conclusion.** The race is real in the drop-in API, but shoppers can't reach it
through the standard forms. It only matters for custom code that calls
`setShippingAddress` directly; nothing in this storefront does.

### Model with the checkbox lock

The first model missed the lock, so it allowed more interleavings than the UI does.
`BillToShipping.Form` adds it. Typing starts a pending edit (`edit`), and the save is
queued later (`fire`), reading the published value. While an edit is pending, the
checkbox ignores clicks. Publication still lags, and `fire` may still run before it.

`form_saves_billing_follows_shipping` proves that billing equals shipping whenever
the box is ticked, published and nothing is queued. This holds in every reachable
state, given one timing assumption: typing doesn't start within one render of a
click. Two counterexamples show that each piece is needed:

- **Without the lock:** type, tick, then the save fires. This is the probe's
  clock-controlled trace, which the real lock blocked.
- **Without the timing assumption:** tick, then start typing before publication.

The model's lock ends when the save is queued. The real one lasts until the save
completes, so the real UI is at least as protected.

## Checkout: Place Order gate

`Payment/PlaceOrderGate.lean` asks: when `placeOrder` is sent, does the cart hold the
email and shipping address the shopper sees? `placeOrder` comes from the order
drop-in and doesn't wait for the checkout update queue, so the only guard is the
button being disabled.

What the model copies from the drop-in:

- Typing starts a one-second debounce; then the save joins the update queue.
- Shipping input sets the address lock; email input doesn't.
- Leaving the email field (pressing the button) sends its pending save at once.
- The button is disabled while the queue is busy or the lock is set, as of the
  last render.

`placed_matches` proves the cart matches the forms whenever `placeOrder` is sent,
given one timing assumption: a render happens between the last change and the
release of the button. The counterexample `tap` drops it: type an email and tap
Place Order within one frame. The email save is queued but the button still looks
enabled, so the order goes out with the old email. `slowTap` shows the same shopper
with a render in between: the first tap is ignored and the second places correctly.

### Browser check

`npm run probe:place-order` changes a guest's email and presses Place Order right
away, on a phone-sized touch screen, with `placeOrder` and payment writes blocked
(same local setup as the billing probe, including a new guest cart; the order uses
Check / Money order). Times are from the press:

| Press | What happened | Matches |
| --- | --- | --- |
| Tap (touch) | The touch sequence blurred the email field; the button disabled before Chrome's compatibility click could land. No `placeOrder`. | `slowTap` |
| Mouse click | Blur queued the save; the button disabled before the click landed. No `placeOrder`. | `slowTap` |
| Blur and click in one JS task | Click hit an enabled button; `placeOrder` was sent at ~228 ms while the cart still had the old email (it switched at ~467 ms; the save finished at ~759 ms). | `tap` |

So a shopper's first press after editing the email is silently ignored and they
have to press again; that is safe, if slightly confusing. The unsafe case needs
blur and click with no render in between, which real input didn't produce here:
scripts, automation or custom code calling `click()` can hit it. Since `placeOrder`
was blocked, the probe shows it was sent before the new email reached the cart, not
which email the order would have used. Real mobile browsers weren't tested; the
probe uses Chrome's touch emulation.

The probe asserts these outcomes: for real touch/mouse input, the button must render
disabled during the email save, no click may reach it and no `placeOrder` may be
sent; the same-task case must send a blocked `placeOrder` before the email save
completes. In every case the new email must reach the cart. Payment and order writes
remain blocked, so no order is submitted. The probe prints a JSON report and saves
`place-order-tap.png` and `place-order-same-task.png` in `.artifacts/browser/`.

## Connection to the implementation

The relevant integration is
`blocks/commerce-checkout/commerce-checkout.js`: its hosted-card path awaits
`submitCreditCard()` and then calls `orderApi.placeOrder(cartId)`.

`test/harness.mjs` extracts and evaluates the **actual two callback declarations**
in an isolated Node VM, replacing payment/order APIs and spinner utilities with
fakes. Extraction fails if the source markers change. It does not mount checkout,
execute the installed SDK, or exercise the place-order component's own guards.

Hegel generates single-attempt outcomes and waiting schedules. These cases agree
with the Lean executable's request counts: order placement waits for successful
preparation; validation aborts place no order; an unknown error propagates.
Another generated test checks the JSON trace adapter against the proved
accounting invariant. This is a bounded implementation comparison, **not a
refinement proof of the JavaScript**.

The original callback-only characterization tests deliberately expose differences
from the reference policy:

1. Invoking the callback twice before preparation resolves invokes payment twice.
2. Retrying after a simulated lost payment response invokes payment again.
3. Retrying after a simulated lost order response repeats payment and order calls.

These are synthetic callback-level witnesses, **not demonstrated duplicate
charges/orders or proof that shoppers can reach these sequences**. UI guards,
SDK single-flight behavior, and server idempotency may prevent or absorb them.
The tests characterize the current source, so a future guard can legitimately
require updating these expectations.

### Real drop-in boundary

`test/dropin-harness.mjs` moves the simulated boundary outward. It executes the
unmodified vendored Payment Services API, initializer, rendered `CreditCard`
container, render provider, localization, event bus and Preact modules in a fresh
JSDOM realm. Only the external `window.PaymentServicesSDK` is replaced within
that payment path. Native BroadcastChannels are namespaced per realm for
isolation; JSDOM supplies the browser DOM. No private form-registration function,
source rewrite, or replacement of `submitCreditCard()` is used in this layer.

The fake external SDK supplies availability, field-validation state, render and
teardown handles, submission promises, and success/error callbacks. Network
access through fetch, XHR, WebSocket, beacon and resource loading is blocked.
The checkout callback is still extracted as above; its order API and spinner
remain faked, so this is not a full checkout UI or order-drop-in test.

`test/dropin.test.mjs` establishes:

- Initialization, mounted-form, validation and selected-method guards execute in
  the real API. Invalid fields are focused without SDK submission.
- The real form waits for both the SDK submission promise and its success
  callback; transport completion alone does not release order placement.
- Unmount tears down hosted fields and unregisters the active form.
- Overlapping real API calls reach the fake SDK twice. Under this simulated
  acceptance, the first caller remains pending after both success callbacks.
- After a rejected SDK submission promise, another call can reach the SDK again.
  A late success callback from the first request can resolve the newer caller's
  shared completion reference once its transport promise resolves.
- Retrying the checkout callback after a lost order response repeats real
  payment preparation and the faked order request.

The overlap/late-callback cases are **adversarial external SDK schedules**, not
proof that the real SDK exposes those schedules. They show which guarantees
the drop-in does not independently enforce. The additional evidence below narrows
which schedules are plausible. `npm run demo` exercises the real drop-in retry
witness, not a financial transaction.

### Actual Adobe SDK, modeled PayPal boundary

`test/real-sdk-harness.mjs` executes the unmodified external Adobe SDK together
with the real drop-in. Only Commerce GraphQL and PayPal HostedFields are
simulated in this layer. The SDK bundle is not committed.

- Source: `https://payments-sdk.live.commerce-payment-services.com/v0/7/PaymentSDK.js?v=0.7.0`
- SHA-256: `c63ac912f6b8e89cd97932ba6381a048f8e780c4dd7b444e2c20fd863ed03bd0`
- Reviewed PayPal bootstrap: version `5.0.585`, downloaded from the `sdk_params`
  returned by the configured store. Its source includes a per-rendered-instance
  submission latch and the error `Hosted Fields payment is already in progress.`
  before a second `createOrder` call. The served configuration uses sandbox
  endpoints. This is not a backend idempotency or settlement guarantee.

The Adobe SDK itself has no observed submission latch in the hosted-card class.
On an ordinary provider rejection it awaits field teardown and re-render, then
calls `onError`; it normally absorbs the provider exception in its own submission
promise. Therefore a bare rejected promise followed by an arbitrary late success,
as allowed by the earlier fake, is **not established as its ordinary contract**.
The [drop-in function documentation](https://experienceleague.adobe.com/en/tools/commerce-storefront/dropins/payment-services/functions/)
does not promise concurrent-call safety or backend idempotency.

`test/sdk-cases.mjs` characterizes five schedules:

1. Successful provider completion reaches the real drop-in through the real SDK.
2. Provider rejection triggers teardown/re-render and localized rejection. A
   caller retry emits another **mocked** `CreatePaymentOrder`; the model instead
   remains unknown without authoritative no-effect evidence.
3. A permissive provider admits both overlapping calls, leaving the first
   drop-in caller pending. This permissive behavior is **not the reviewed PayPal
   same-instance behavior**.
4. With the reviewed PayPal latch represented at the provider boundary, the
   second call is rejected before duplicate provider work, but the SDK tears down
   the shared fields and the first drop-in completion reference is still lost.
5. Conditionally, if an old provider operation can complete after teardown, a
   re-rendered instance admits a new call and the old success can satisfy the new
   completion reference, even if the new operation later fails.

Cases 4 and 5 execute the actual Adobe SDK but not the actual PayPal submit/
teardown implementation. In particular, completion of an old operation after
teardown has **not** been established against the live provider. These are
implementation witnesses under explicit provider assumptions, not demonstrated
shopper-visible races, duplicate charges, or duplicate orders.

### Real-browser reachability, without payment submission

With an isolated AEM server running on port 3107 and Chrome installed:

```sh
aem up --port 3107 --no-open --no-livereload --no-stop-other \
  --url https://main--lab-store--keoko.aem.page
# In a separate terminal:
cd formal/payment
npm run probe:browser
```

The probe uses a separate headless browser context, the real storefront cart API,
the core Commerce endpoint, and the real Adobe/PayPal scripts. It creates a guest
cart with one `VA18-GO-NA` item if its saved cart is absent, selects hosted-card
payment, and persists the selection through the real checkout API. It enters no
card data. All three provider-hosted inputs load, and submitting empty fields
rejects with `payment-services/credit-card-form-invalid` before any payment/order
operation is attempted.

Payment/order operations and all non-read-only PayPal/Braintree requests are
blocked by browser routing; provider telemetry POSTs are consequently blocked
too. Service workers are disabled. The probe checks the expected backend before
starting. A checkout screenshot, report, and reusable synthetic guest-cart browser
state stay in ignored `.artifacts/browser/`; do not publish those session files.

Two guest carts were created during the investigation; subsequent probe runs
reuse the saved second cart. No card data, payment orders, Commerce orders,
authorizations, captures, or refunds were submitted. Valid-card double-click
reachability and spinner-overlay behavior remain **unverified**. Programmatic
API invocation is not evidence that a shopper can bypass the actual UI.

### Reconciling the model with these results

The evidence does not justify weakening the Lean policy or claiming JavaScript
refinement. It identifies concrete obligations at the application/drop-in boundary:

| Model obligation | Implementation evidence / missing contract |
| --- | --- |
| One active logical attempt | PayPal guards one field instance, not the whole checkout or a re-rendered instance. |
| Result belongs to its request ID | The drop-in uses a shared mutable completion reference; callbacks carry no model request ID. |
| Unknown outcome blocks retry | Generic SDK rejection supplies no authoritative no-effect/reconciliation result. |
| Preparation precedes order | Actual callback and drop-in tests enforce waiting, but success is not capture/settlement. |
| Order retry revalidates payment | The callback repeats `submitCreditCard()` rather than querying `getPaymentOrder` status. |

Preflight validation failure occurs before a modeled payment request. An
unclassified error after SDK submission must conservatively map to
`payment-timeout:N`, not `payment-no-effect:N`; this event means "unknown outcome"
even when the JavaScript surface reports an exception rather than a literal
timeout. Only authoritative evidence can enable the latter event. A
single-flight guard alone would not solve ambiguous retries across requests,
reloads, or devices.

## Provider contract evidence

Checked on 2026-12-01 against the configured store's GraphQL schema (read-only
introspection), the pinned Adobe SDK v0.7.0, and public documentation/source.
"Source-inferred" means derived from code, not a documented guarantee.

| Model element | Evidence | Status |
| --- | --- | --- |
| Where funds move | Adobe's [checkout workflow](https://developer.adobe.com/commerce/webapi/graphql/payment-services-extension/workflows/checkout) creates a payment order, then authorizes with PayPal during `placeOrder`. Repeated preparation creates unprocessed PayPal orders, not charges. | Documented |
| Client idempotency keys | `CreatePaymentOrderInput` is `cartId, location, methodCode, paymentSource, vaultIntent`; `PlaceOrderInput` is `cart_id`. The SDK sends no `PayPal-Request-Id`. | Schema/SDK verified |
| One order per cart | [`QuoteManagement::placeOrder`](https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/Quote/Model/QuoteManagement.php#L442-L465) takes a nonblocking [`CartMutex`](https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/Quote/Model/CartMutex.php#L43-L60), places the order, then [deactivates the quote](https://github.com/magento/magento2/blob/2.4-develop/app/code/Magento/Quote/Model/QuoteManagement.php#L682-L695). Modeled in `Payment/Cart.lean`. | Source-inferred |
| `order-cart-inactive` | `PlaceOrderErrorCodes` includes `CART_NOT_ACTIVE`. Assumes the cart is deactivated only by order placement; the SDK also exposes `setCartAsInactive`, which this flow must not call before ordering. | Schema verified; assumption |
| `reconcile-payment-*`, `payment-valid/voided` | `getPaymentOrder(cartId, id)` returns `id, mp_order_id, status` ([docs](https://developer.adobe.com/commerce/webapi/graphql/payment-services-extension/queries/get-payment-order)). Requires the ID, which a lost `createPaymentOrder` response does not provide. Mapping PayPal statuses to valid/voided is not established. | Partial |
| `reconcile-order-no-effect` | An active cart is not proof of no order: a request may still be in flight. [`guestOrder`](https://developer.adobe.com/commerce/webapi/graphql/schema/orders/queries/guest-order) needs the order number a lost response withholds; only signed-in shoppers can list orders. Retrying `placeOrder` on the same cart avoids needing it (`Payment/Composed.lean`), under the per-cart mutex assumption. | Gap; bypassed by retry |
| Preparation reusable | Not guaranteed: an approved PayPal order may be authorized, captured, voided, or expired (3 h default). Authorize-mode failures may be [auto-voided](https://experienceleague.adobe.com/en/docs/commerce/payment-services/payments-checkout/checkout#order-auto-voided-if-error). | Unknown; now modeled as a lookup |
| Retry re-authorization | PayPal [documents](https://developer.paypal.com/api/rest/integration/orders-api/troubleshooting/) `ORDER_ALREADY_AUTHORIZED` / `ORDER_ALREADY_CAPTURED` for a repeated operation: an existing effect, not a second hold. Whether Payment Services relies on this or on `PayPal-Request-Id` is unverified. | Documented for PayPal only |
| Charge without order | Adobe auto-voids an authorization without a Commerce order **only in Authorize mode**. In Authorize and Capture mode, no automatic refund for a capture without an order is documented. `Payment/Settlement.lean` shows retries cannot recover unless Payment Services accepts an existing capture. | **Gap**; modeled |
| Configured mode | `getPaymentConfig(location: CHECKOUT)` on the configured store reports `payment_intent: authorize` for hosted fields and all other methods (checked 2026-12-01). The stranded-capture case applies only if this changes to Authorize and Capture. | Store verified |

`payment-valid` / `payment-voided` mapping, using PayPal Orders v2
[order](https://github.com/paypal/PayPal-Java-Server-SDK/blob/main/doc/models/order-status.md),
[authorization](https://github.com/paypal/PayPal-Java-Server-SDK/blob/main/doc/models/authorization-status.md) and
[capture](https://github.com/paypal/PayPal-Java-Server-SDK/blob/main/doc/models/capture-status.md) statuses.
`getPaymentOrder` documents `APPROVED` in its example but not that it returns
unmodified PayPal statuses.

| Status | Model event |
| --- | --- |
| Order `APPROVED` (fresh lookup) | `payment-valid` |
| Order `COMPLETED`; authorization `CREATED`, `CAPTURED`, `PARTIALLY_CAPTURED`; capture `COMPLETED`, `PARTIALLY_REFUNDED` | Existing effect: never `payment-voided` |
| Order `CREATED`, `SAVED`, `PAYER_ACTION_REQUIRED`, `VOIDED`; authorization `PENDING`, `DENIED`, `VOIDED`; capture `PENDING`, `DECLINED`, `FAILED`, `REFUNDED` | No event: remains unknown |

No single status justifies `payment-voided`; it requires evidence that **all**
authorizations and captures for the preparation have no remaining effect. Until
then, the safe outcome after an order no-effect is reuse on `APPROVED` or stay
in `revalidating`.

A failure between order placement and quote deactivation, extensions, async
order placement, or a different placement path can break the per-cart guarantee.

### Products without Catalog Service

`test/fixtures/products.json` records in-stock simple products discovered through
the supplied store's **core Commerce GraphQL endpoint**, not Catalog Service.
The offline cart uses `VA18-GO-NA` (Gold Cirque Earrings); alternatives are
`VA16-GO-NA` and `VA13-GO-NA`. This is a synthetic cart published through the real
event bus. The separately invoked browser probe creates a real guest cart.
Stock and prices are snapshots.

The offline initializer receives the configured `commerce-core-endpoint` and
store view, but its fakes do not contact that backend. To rediscover current
products with a separate, read-only request:

```sh
npm run products
```

This command reads `config.json`, queries the core endpoint, and prints up to
three in-stock simple products. It neither writes fixtures nor creates carts,
orders or payment orders. The default automated test suite stays fully offline.

## Scope boundary

There is no production guard, retry policy, reconciliation endpoint, or
idempotency-key implementation here. The provider contract has been partially
validated above. A production guard still needs:

- Payment Services confirmation that a retried `placeOrder` relies on PayPal's
  already-authorized/captured semantics, and whether it then creates the order
  (`acceptsExisting`).
- A compensation path for a capture without an order in Authorize and Capture mode.
- An authoritative basis for `payment-voided`.
- Further investigation of valid-card UI reachability and teardown semantics.

The regression cases are intentionally characterizations,
not shipped fixes or proof that these contracts currently hold.

Cart/amount changes, hosted-field validation internals, authentication/3DS,
general cancel/unmount guarantees, client state across tabs/devices or reloads
(server-side concurrent `placeOrder` is covered by `Payment/Cart.lean`),
refunds, PayPal-side authorization/capture internals, and webhook protocols are out of
scope; `Payment/Settlement.lean` treats authorization and capture abstractly. There is
no liveness proof: unknown outcomes may remain unknown indefinitely.

All experiment files are excluded from EDS delivery through `.hlxignore`.
Dependencies, downloaded SDKs, browser state, Lean builds and the optional local
toolchain are gitignored.
