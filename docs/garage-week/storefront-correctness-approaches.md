# Garage Week: checking the correctness of EDS storefronts and drop-ins

_December 2026 · `keoko/lab-store` · focus: the Commerce checkout page_

This report compares the approaches explored during Garage Week to find
correctness problems in an AEM Edge Delivery Services (EDS) storefront built
with Adobe Commerce drop-ins. Each branch is a different technique. The report
covers what each found, its strengths and weaknesses, how it fits into
storefront and drop-in development, and what to explore next.

`style-picker` and `experiments` are unrelated and are excluded. `main` is the
baseline: it holds the storefront and the Antithesis research notes
(`antithesis/scratchbook/`) that seeded several of the properties.

## TL;DR

1. **No single technique is enough; together they form an evidence ladder.**
   Models and proofs find protocol bugs cheaply. Deterministic simulation turns
   them into replayable reproducers. Real-browser exploration against the live
   sandbox shows which ones a shopper can actually reach.
2. **The same defects were found independently by several approaches**, which
   is the strongest signal that they are real:
   - silent rejection of address saves, with Place Order still enabled;
   - stale cart or checkout state after a lost or reordered response;
   - partial commits that the drop-in never publishes;
   - stale-view checkout, where the order differs from what the shopper sees.
3. **Most real defects sit in the drop-ins' state publication**, not in EDS
   block code:
   - when a response is rejected, partial, lost or out of order, the drop-in
     often publishes nothing, or publishes the wrong thing;
   - there is no request ordering or fencing, and no outcome callback for
     saves.

   These belong to the drop-in team and are best fixed upstream. Issue #4 and
   DST's SDK contract proposal are the concrete handoff.
4. **Property-based testing with independent oracles beats example tests here.**
   Every finding came from comparing the UI or drop-in state with an
   independent source of truth: a fresh Commerce read, a backend commit ledger,
   or a model checked against Commerce.
5. **Recommended adoption:**
   - Fast deterministic layers (Hegel in-memory, fast-check scheduler
     properties, DST address core, Bombadil policy/fixture tests) gate every PR.
   - Live-sandbox Bombadil campaigns, swarms and Hegel sandbox mode run nightly
     or on drop-in upgrades.
   - Lean is reserved for protocol design (payments, retries, idempotency).

## Branches at a glance

| Branch | Tip | PR | Technique | Primary layer | Oracle |
|---|---|---|---|---|---|
| [`bombadil-property-testing`](https://github.com/keoko/lab-store/tree/9934355649fc1160565bdf0a8a972bc24f219110/test/bombadil) | `99343556` | #1 | Bombadil: property-based exploration of the real browser, with temporal (LTL) properties | Real storefront in Chromium against the live Commerce sandbox | Fresh, uncached Commerce reads; captured GraphQL responses; visible UI |
| [`keyboard-checkout-swarms`](https://github.com/keoko/lab-store/tree/1fb8a8ae208f32c0f9dcbc50b5bfc6b42adf49d1/test/bombadil) | `1fb8a8ae` | #5 | Bombadil plus keyboard contracts and swarm testing (action profiles) | Same as above | Same, plus dialog focus/keyboard contract |
| [`hegel-property-testing`](https://github.com/keoko/lab-store/tree/1f0fefd9f3849bfb478d6e3861fe88c7fbce9d81/test/hegel) | `1f0fefd9` | #2 | Hegel: stateful property-based testing with shrinking | Real drop-in bundles in a Node `vm` realm (no browser) against an in-memory model or the live sandbox | Hand-written Commerce models, themselves checked against the sandbox |
| `explore/dst-eds-dropins` | `2512dfeb` | local only | Deterministic simulation testing (DST): seeded workloads, fault injection, replay and minimization | Real EDS page and drop-ins in Playwright against a stateful fake Commerce; pure core in a VM | Backend commit ledger; trusted form intent at `pointerdown` |
| [`lean-formal-methods`](https://github.com/keoko/lab-store/tree/731778fc529181da6730c880f09da5f4b9c9106b/formal/payment) | `731778fc` | #3 | Lean 4 formal models and proofs, plus characterization of the implementation and browser probes | Abstract protocol models, then VM, JSDOM and Playwright probes | Theorems over all finite traces; counterexamples drive probes |
| `ralph-loop` | `258090df` | local only | Agent "Ralph loop", with Bombadil and fast-check properties as back pressure | `node:vm` simulation with a `fc.scheduler()` fake `fetch`; Bombadil UI tier | Properties guarded by a hash lock |

`keyboard-checkout-swarms` contains all of `bombadil-property-testing` plus one
commit. `lean-formal-methods`, `ralph-loop` and `explore/dst-eds-dropins`
forked from an early Bombadil state; only their unique commits are assessed
here. Test code is excluded from EDS delivery through `.hlxignore` (`test/*`,
`formal/`, `*.md`).

---

## 1. Bombadil: real-browser property exploration (PR #1)

**Idea.** [Bombadil](https://github.com/antithesishq/bombadil) drives the real
storefront in Chromium with generated actions. After every step it checks
temporal properties ("always", "eventually within N seconds"). The specs choose
the actions from an allowlist of real controls: fields, country, shipping and
payment radios, Sign in, coupons, navigation. They never click Place Order
unless an explicit order mode is used.

**How it observes truth.**
- A `fetch` probe records every GraphQL request and response, and blocks
  payment and order mutations.
- Named, uncached oracle queries (`BombadilRejectedMethodCart`,
  `BombadilSignInCart`, `BombadilPaymentCart`, `BombadilCouponCart`) re-read
  the cart independently, without touching the drop-in cache.
- Oracle reads are discarded if any input or save overlaps them, and missing
  oracle data counts as a failure, not a pass.

**Properties.** Highlights from `test/bombadil/README.md`:
- `backendErrorsAreShown`, `addressErrorsAreShown`, `addressFieldsFollowCountry`
- `billingFollowsShipping`, `selectedMethodsMatchServer`, `summaryMatchesServer`
- `placeOrderReflectsServer`, `placeOrderUsesShownEmail`
- `rejectedMethodsMatchFreshCart`
- Sign-out privacy (`signOutLeavesNoCustomerData`), and real Sign in through
  AuthCombine (cancel, rejected, and merged cart)
- Payment selection across shipping and country changes
- Coupon apply, remove and reject integrity
- PDP option and add-to-cart integrity, with fault injection
- Cart cache and header badge consistency

**Run.** Start the local server (`npm start`), then:

```sh
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --time-limit 30m --run-time-limit 45s
npm run test:bombadil -- --scope checkout --allow-cart --customer signin
npm run test:bombadil -- --scope checkout --allow-cart --payment-transitions
npm run test:bombadil -- --scope checkout --allow-cart --coupon-code 10-OFF --height 1800
npm run test:bombadil:checks   # policy tests and controlled browser fixtures, no Commerce
```

**Findings** (live sandbox; not fixed, by design):

*Checkout feedback and integrity*
- Server rejections are not shown to the shopper: phone `abc`, and a
  whitespace-only first name, city or street. The same happens for billing on
  virtual carts.
- After a rejected edit, the page keeps showing the rejected value and Place
  Order stays enabled, so an order would use the previously saved value
  (`placeOrderReflectsServer`).
- A Place Order click immediately after typing an email was sent while
  `setGuestEmail` was still in flight (`placeOrderUsesShownEmail`). See the
  input-fidelity caveat under *Validity threats*.

*Other pages and flows*
- Sign-out leaves the customer's typed address and wishlist cache in
  `sessionStorage`, and they prefill the next guest checkout.
- PDP: an option race leaves Add to Cart enabled for an incomplete selection.
  A lost add response leaves a stale cart and badge, and a retry adds a second
  unit.

*Clean runs*
- Recent sign-in, payment and coupon scenarios found no violations:
  - cart merge to quantity 2;
  - Bank Transfer preserved across free→flat shipping and US→Madagascar;
  - `10-OFF` gives −$3; removal restores $30; an invalid code shows scoped
    feedback.
- A controlled experiment confirmed that shipping eligibility follows the
  country: US offers free and flat rate, Madagascar only flat rate.

**Pros**
- Highest fidelity: the real blocks, drop-ins, CSS and network against real
  Commerce.
- Finds what a shopper can actually reach.
- Traces, screenshots and the last five inputs make diagnosis easy.
- Properties read like product requirements.

**Cons**
- Nondeterministic: replay against a live backend is best effort.
- Needs a sandbox, synthetic data and a running local server.
- Runs take minutes.
- Some branches can't be reached live (no real rejected method save has been
  observed), so they are covered only by fixtures.
- The harness is complex, and several "failures" turned out to be harness
  artifacts. One example is the stale runtime endpoint cached in
  `sessionStorage`, which invalidated early coupon results.

## 2. Keyboard contracts and checkout swarms (PR #5)

**Keyboard mode (`--keyboard`).** Real Enter, Tab and Escape keys on the
checkout Sign in dialog and the cart Edit dialog. A run must complete a full
cycle. Controlled fixtures (a checkout-style Sign in trigger at 1280, 768 and
390 px) check that broken focus handling fails; the cart Edit dialog has no
fixture. Each dialog must:
- open within 15 s;
- keep focus inside while open;
- close on Escape within 2 s;
- return focus within 1 s.

**Swarm mode (`--swarm`).** Each fresh browser run gets one action profile:
`fields`, `country-methods` or `navigation`. Swarm testing deliberately narrows
the action mix per run so that deep states are reached more often. `--swarm`
requires `--fuzz`; `--swarm-profile` pins one profile (default `random`), and
`swarmProfileStaysFixed` checks that a run keeps it. Reports count UI and
server transitions per profile, and a random campaign that misses a profile is
incomplete.

```sh
npm run test:bombadil -- --scope checkout --allow-cart --keyboard
npm run test:bombadil -- --scope checkout --allow-cart --fuzz --swarm
```

**Live results.** 3 × 60 s per profile, 314 mutations, 0 orders:
- `fields`: unshown rejections for city and last name, and one
  `placeOrderReflectsServer` violation.
- `country-methods`: an unshown "Region is required" rejection.
- `navigation`: clean.
- No keyboard defect was found.

**Upstream handoff.** A loopback fixture calls checkout 3.5.0's real
`setAddressOnCart` and `ServerError` with the live rejection messages. It
reproduces issue #4 deterministically for the drop-in team.

**Pros:** cheap extensions of the existing harness; real accessibility
coverage; more varied fuzzing; a good pattern for converting a live finding
into a deterministic reproducer.
**Cons:** same live-sandbox nondeterminism as Bombadil. No Shift+Tab, because
Bombadil 0.8 has no modifier chords.

## 3. Hegel: stateful PBT of the drop-in APIs (PR #2)

**Idea.** Random sequences of calls to the real drop-in APIs (cart 3.4.1,
checkout 3.5.0, auth) run in a fresh Node `vm` realm per case, built from the
installed bundles. There is no browser. Hegel shrinks every failure to a
minimal reproduction and stores it.

**Backends.**
- In-memory Commerce models, with faults: network failure before or after
  commit, and out-of-order delivery.
- Opt-in live sandbox (`HEGEL_SANDBOX=1`), which holds real responses and
  releases them in any order.

**Oracles.** The models are written from Commerce's behaviour, not from the
drop-in code, and model-vs-sandbox tests (`cart-model`, `checkout-model`,
`shipping-model`, `guest-email`) keep them honest. Main properties:
- Each call rejects if and only if one of its requests failed.
- Published and persisted cart and checkout state matches the backend.
- After sign-in, guest items are merged and no guest cart is orphaned.

**Meta-oracles.**
- `knownGap()` passes only while the expected assertion fails, so a fix or a
  changed failure is noticed.
- `detects()` sensitivity tests seed a bug into the bundle in memory and check
  that the property catches it: a stale publish (cart), a stale queue response
  (addresses), a skipped merge (sign-in), and an ignored `cart/updated`
  (checkout page).
- A weekly `dropin-canary` workflow runs the suite against `@latest` drop-ins.

**Run.**
- `npm run test:hegel` takes about 30 s and runs in CI in `main.yaml`.
- `HEGEL_TEST_CASES=1000` gives a deeper run.
- Sandbox mode takes minutes and is manual only.

**Findings.** About 14 drop-in gaps, most reproduced on the sandbox. All 8
known gaps that were checked still reproduce on the alpha drop-ins.

*Checkout*
- **Partial address commit:** with bill-to-shipping on, a rejected shipping
  address still commits billing, and the drop-in never publishes it.
- **Address saved despite a server error** (region text such as `1.5`).
- **Stale shipping fields:** switching from Texas to GB keeps "Texas" and the
  old postcode.

*Cart*
- Partial add not published.
- Unsaved quantity published before errors are checked.
- Option change not atomic.
- Lost response never reconciled (model only).
- No request ordering: the last response wins.

*Sign-in*
- A cart change during sign-in breaks the cart until reload.
- Signing in during cart initialization merges nothing.

*Checkout page*
- **Rejected method:** Commerce has cleared the previous method, but the UI
  still shows it.
- **Stale refresh:** the `getCart` refetch runs outside the mutation queue.
- **Rejected bill-to-shipping save.**
- **Login form emails:** the form's pattern is looser than Commerce's check.

**Pros**
- The best defect yield per minute, each with a minimal shrunk reproduction.
- Uses the real shipped bundles.
- Fast and deterministic, so it is fit for PR CI.
- The known-gap and canary pattern turns bugs into upgrade tripwires.

**Cons**
- Large hand-written models (about 12.5k lines with fixtures) must track
  Commerce changes; for example, the sandbox's 3-unit cap was later removed.
- Blind to UI and block code.
- Rewriting minified bundles into a `vm` is fragile across drop-in builds.
- Sandbox mode is slow and needs fixtures on the tenant.

## 4. Deterministic simulation testing (`explore/dst-eds-dropins`, local)

**Idea.** Four layers, documented in `test/simulation/README.md`:
1. **Offline browser pilot.** The real EDS page and installed drop-ins run in
   Playwright against a loopback, stateful fake Commerce. A seed selects the
   workload and faults: held response, HTTP 500, GraphQL error with 200, and
   disconnect before or after commit. Runs replay (`--replay --repeat N`) and
   minimize (`--minimize`).
2. **Seeded DST of the production address-save coordinator** in a VM with a
   virtual scheduler: 1,000 seeds, no browser.
3. **SDK boundary contract:** the same traces run through the fake adapter and
   through the real forms, both checked against independent expectations.
4. **Pure deterministic checkout reference core** plus a browser demo
   (prototype only).

Its own README is explicit that this is "controlled, replayable API
interleaving testing, not a deterministic browser VM".

**Oracles.**
- The fake backend's commit ledger is the source of truth.
- Trusted form intent is captured at a real `pointerdown`, then followed to the
  request sent, the backend state and the order.
- Single submission under a native double-click.
- Every oracle has negative controls.

**Findings** (offline, real installed drop-ins):
- **Rejected guest address save.** No error is shown, Place Order stays
  enabled, and the order uses the old address (the same defect as issue #4).
  Root cause: `setAddressOnCart` in checkout 3.5.0 exposes no outcome to
  callers.
  - The branch includes a **storefront workaround**: a save coordinator and
    adapter, plus an `addAfterHook` that rejects invalid address responses.
  - It also proposes an **SDK-owned save lifecycle**: dirty → saving →
    saved/rejected/unknown.
- **Stale shipping refresh.**
  - The UI shows Express at $12; the backend holds Ground at a $27 total.
  - Place Order creates a Ground order the shopper didn't choose.
  - A source-built SDK candidate that fences the refreshes passes. Candidates
    are swapped with `--checkout-sdk <dist>` and verified by hash on replay.
- **Cart:** a lost add response and a stale `refreshCart()` both leave the
  cache stale. These are kept as expected-failure tests.
- **Layout:** at exactly 768 px both the mobile and desktop CSS apply.

**Pros**
- Replayable and minimizable.
- No sandbox or credentials needed, so it is CI-able.
- The only approach that can **A/B a candidate drop-in build** against the
  same traces, which is ideal for the drop-in team.
- Intent oracles catch "the order differs from what the shopper saw".

**Cons**
- About 8.6k lines, and the fake backend must follow each drop-in version.
- Narrow model: one cart and one product; no tax, discounts, auth or tabs.
- The storefront workaround duplicates logic that should live in the SDK.
- Not wired into CI yet.

## 5. Lean formal methods (PR #3)

**Idea.** Lean 4 models of the payment and order submission protocol,
bill-to-shipping publication and the Place Order gate. Theorems hold over
**every finite event trace**, and an axiom audit runs in `npm test`.
Counterexamples for weakened policies then guide implementation probes:
- the real `commerce-checkout.js` callbacks in a VM, with Hegel-generated
  schedules;
- the real Payment Services drop-in in JSDOM;
- the hash-pinned SDK;
- Playwright probes against `aem up` with order and payment writes aborted.

**Representative theorems**
- **Retries:** `retries_place_at_most_one_order`,
  `ambiguous_order_blocks_retry`, `order_requires_payment_confirmation`.
- **Settlement:** `authorize_mode_never_captures`,
  `stranded_capture_is_permanent`.
- **Bill-to-shipping:** `atomic_publish_billing_follows_shipping`, and
  `form_saves_billing_follows_shipping` under the checkbox lock.
- **Place Order gate:** `placed_matches`.

**Findings**
- **Bill-to-shipping race:** reproduced in a browser through the API (tick,
  then `setShippingAddress` in the same task). The UI path is protected by the
  checkbox lock.
- **Place Order gate:**
  - Real touch and mouse presses are safe: the first press after an email edit
    is silently ignored.
  - A blur and click in one JS task sends `placeOrder` with the old email.
- **Payment callbacks and drop-in, characterized:**
  - Double invocation or retry after a lost order response repeats payment.
  - A shared completion reference lets a late success resolve a newer caller.
- **Evidence gaps:** there are no request IDs, idempotency keys or
  authoritative "no effect" evidence.
- **Store mode:** the store runs in Authorize mode, so the stranded-capture
  case doesn't apply today.
- **The models were corrected twice by evidence:** the missing checkbox lock,
  and the "overlapping saves" claim.

**Pros**
- The strongest guarantees: exhaustive over traces, with explicit assumptions.
- Counterexamples aim the probes.
- The provider-contract analysis is a good design artifact for payments and
  drop-in protocol work.

**Cons**
- No refinement link to the JavaScript, so the models can drift.
- Needs Lean expertise and a toolchain.
- Findings tend to be "safe for shoppers, unsafe for API callers".
- The probes need a local server, and none of it is in CI.

## 6. Ralph loop: properties as agent back pressure (`ralph-loop`, local)

**Idea.** `ralph/loop.sh N` reruns a coding agent with fresh context on
`PROMPT.md`, one `fix_plan.md` item per pass. Properties provide the back
pressure, in tiers:

| Tier | When | Deterministic |
|---|---|---|
| Lint, policy tests and seeded fast-check scheduler properties (seconds) | Every pass | Yes |
| Random-seed fast-check exploration (2,000 runs) | After each commit | Replayable from the report |
| One-minute live Bombadil run | After each commit | No |

**Guardrails.**
- `properties.lock` hashes the tests, configs and loop files; the guard runs
  before and after every pass.
- Agent writes to protected paths, and git/gh commands, are denied.
- The loop refuses `main`.
- A pass that checks off an item whose property still fails is rejected; three
  rejections stop the loop.
- In CI, PRs touching guarded files need a `properties-reviewed` label.

**Results.**
- **Fixed:** the agent fixed one real defect in a single pass. A context
  change during the first render of `product-recommendations` was dropped
  (`a5ce66a6`); a human accepted the fix and made the property blocking.
- **Flagged:** the agent spotted a replay-scoping bug in the harness.
- **Still open:** cart staleness after a lost response.

**Pros:** fast, replayable scheduler properties; a credible anti-cheating
design; shows properties can be an executable spec for agents.
**Cons:** n = 1. The drop-ins are off-limits, so it can't fix the main class of
defects. It depends on hand-written properties.

---

## Comparison

| Dimension | Bombadil (+keyboard/swarms) | Hegel | DST | Lean | Ralph loop |
|---|---|---|---|---|---|
| What runs | Real page, real drop-ins, real Commerce | Real drop-in bundles, no DOM | Real page and drop-ins, fake Commerce | Abstract models, then probes | Storefront modules in a VM, plus Bombadil |
| Finds shopper-reachable bugs | **Best** | Indirect: API level | Good: real UI and intent | Weak: mostly API-only | Limited |
| Finds drop-in protocol bugs | Symptoms only | **Best** | Good, with A/B builds | Good for designs | No |
| Determinism and replay | Best effort | Seeded, shrinking | Seeded, replay and minimize | Proofs are total | Seeded fast-check |
| Speed | Minutes | ~30 s (in-memory) | Seconds (core) to minutes (browser) | `lake build` plus seconds | Seconds per pass |
| External dependencies | Sandbox, local server, test data | None; sandbox optional | None (Playwright only) | Lean toolchain; server for probes | Agent CLI; sandbox for the UI tier |
| Oracle cost | Medium: fresh reads, careful synchronization | High: Commerce models | Medium-high: fake backend | High: formal models | Low: reuses properties |
| Maintenance risk | Selectors, timing, sandbox drift | Model drift, bundle rewriting | Fake backend and drop-in drift | Model–code drift | Prompt and guard upkeep |
| CI fit | Fixtures on PRs; campaigns nightly | **PR gate** plus weekly canary | PR (core), nightly (browser) | Proofs in CI if Lean is installed | Guard workflow only |
| Primary audience | Storefront teams, QA | Drop-in developers | Drop-in and storefront developers | Platform and payments architects | Teams automating fixes |

### Corroborated defects

| Defect class | Bombadil/Swarms | Hegel | DST | Lean | Ralph |
|---|---|---|---|---|---|
| Rejected address save not shown; Place Order uses the old value | ✔ live | ✔ (partial commit; saved with error) | ✔ offline, with fix | — | — |
| Stale state after a lost response | ✔ PDP live | ✔ model | ✔ offline | ✔ payment retry | open item |
| Reordered or stale refresh overwrites newer state | — | ✔ sandbox | ✔ shipping, offline | ✔ effect lag | — |
| Place Order racing a pending save | ✔ email (automated click) | — | ✔ intent oracle | ✔ same-task only | — |
| Form validation looser than Commerce | ✔ email, phone, whitespace | ✔ login emails | — | — | — |
| Rejected method keeps the stale UI | fixtures only | ✔ sandbox `todo` | — | — | — |

Root cause in almost every row: **the drop-ins have no explicit outcome,
ordering or reconciliation for mutations.** After a failure, a partial success
or a reorder they publish nothing, or the wrong thing, and they never
re-read.

## Applying this to EDS storefront and drop-in development

**Storefront teams** (blocks, `scripts/`, drop-in integration):
- **Every PR:** lint, Bombadil policy and fixture tests, the Hegel in-memory
  suite, and DST's pure address core. All are offline, seconds to a minute,
  and deterministic.
- **Nightly or pre-release:** Bombadil checkout campaigns and swarm profiles
  against a dedicated sandbox, with order modes disabled. File one issue per
  property violation with its trace.
- **Drop-in upgrades:** use the Hegel canary against `@latest`, and use the
  known-gap tests as tripwires. A gap that starts passing means the drop-in
  fixed it, so the workaround can be removed.
- **Custom integration code** (save coordinators, after-hooks, payment
  callbacks): seeded simulation with a virtual scheduler (DST or fast-check)
  is the cheapest way to cover interleavings.
- **Write properties, not scripts:**
  - "every backend error is followed by visible feedback";
  - "the order matches what the shopper saw";
  - "the UI agrees with an independent fresh read".

  These properties transfer across storefronts; block selectors are the only
  per-site part.

**Drop-in teams:**
- Adopt Hegel-style API properties next to each drop-in, with models checked
  against Commerce: rejects iff a request failed; publishes the committed cart.
- Use the DST harness to A/B source-built candidates against the same failing
  traces before release.
- Expose the contract the storefront needs:
  - mutation outcome events (saved, rejected or unknown);
  - publication of partial results;
  - request ordering or fencing for refetches;
  - injectable transport and scheduler for testing.
- Use Lean-style modelling selectively for submission, retry and idempotency
  design (payments, placeOrder), where exhaustive guarantees matter.

## Validity threats and lessons learned

- **Harness artifacts are common; treat every finding as a hypothesis until
  it is confirmed independently.** Examples:
  - the stale `sessionStorage` config pointed coupon tests at a different
    backend;
  - an anonymous GraphQL mutation was misclassified;
  - Purchase Order's deferred save was flagged although it is intentional;
  - Lean's own over-approximations had to be corrected.
- **Input fidelity matters.**
  - Bombadil's automated click raced the email save.
  - Lean's probe showed real touch and mouse input is blocked by the
    blur/render ordering, while scripted `click()` is not.
  - Prioritize findings by shopper reachability.
- **The live sandbox drifts:** item caps were removed, configuration differed,
  and shared carts persist. Pin the tenant, verify the runtime endpoint, and
  use synthetic data only.
- **Absence of violations is not proof.**
  - Some branches have never been observed live, such as a rejected
    shipping or payment method save.
  - Count completed checks, and fail runs whose oracle data is missing.
- **Models can encode the bug.** Write oracles from Commerce behaviour or
  independent reads, not from drop-in code, and add sensitivity tests
  (`detects()`, negative controls).

## Next steps and explorations

1. **Upstream the contract** (drop-in team): issue #4 plus DST's save-lifecycle
   proposal, the shipping refresh fencing, and Hegel's 14 gaps as reproducers.
   Highest leverage, because it removes the root cause behind most findings.
2. **Wire CI:**
   - merge the deterministic suites (Hegel, DST core, Bombadil fixtures,
     fast-check) as PR gates;
   - add a nightly sandbox job for Bombadil campaigns and swarms, with
     artifact upload kept private.
3. **Package the properties** as a reusable kit for any EDS Commerce
   storefront: shared oracle queries, a fetch probe, and a selector map per
   site.
4. **Close the live-reachability gaps:**
   - force a real rejected method save (stale method list, or an admin
     config change mid-session);
   - test ambiguous order responses and duplicate-order idempotency (fake
     payment only);
   - cover real mobile devices for the Place Order gate.
5. **Unify the harnesses:**
   - run Bombadil specs against DST's fake backend for deterministic replay of
     live findings;
   - feed Hegel's shrunk API traces into DST's browser pilot to check UI
     reachability.
6. **Broaden the domains:** taxes, multiple coupons and price rules,
   customizable options, B2B checkout, discounted order submission, and
   multi-tab sessions. The Antithesis research already lists the contracts for
   these (`antithesis/scratchbook/property-catalog.md`).
7. **Antithesis:** package the three-container topology from the research
   (storefront, fake Commerce, browser driver) to get hosted deterministic
   exploration with fault injection.
8. **Agent loops:** repeat the Ralph experiment on more items, measure accepted
   fixes against rejected passes, and give agents DST and Hegel as back
   pressure for drop-in candidates.

## Evidence provenance

- Pushed branches link to pinned commits above. `explore/dst-eds-dropins`
  (`2512dfeb`) and `ralph-loop` (`258090df`) exist only in the author's local
  clone.
- Findings are taken from each branch's README, PR description and commits:
  - `test/bombadil/README.md`
  - `test/hegel/README.md`
  - `test/simulation/README.md` and `checkout-dropin-integration.md`
  - `formal/payment/README.md`
  - `ralph/README.md`
- Bombadil live results come from local runs on 2026-12-01..03 (artifacts in
  the gitignored `.bombadil/`).
- Each PR's README was checked against its branch code on 2026-12-03 and
  corrected where needed. Offline suites re-run on that date:
  - `npm run test:hegel`: 58 tests, 33 passed, 25 skipped (sandbox), 0 failed,
    28.5 s;
  - `formal/payment` `npm test`: all Lean proofs built, axiom audit printed,
    21/21 Node tests passed;
  - `node --test test/bombadil/swarm.test.mjs`: 2/2 passed.

  Other counts and runtimes are as reported by each branch; live-sandbox
  campaigns were not re-run.
- Severity labels are not assigned. Most findings are drop-in contract gaps
  observed on a sandbox, not production incidents.
