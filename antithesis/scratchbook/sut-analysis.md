---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# System-under-test analysis

## Summary and scope

User scope answer, verbatim: "Just this directory".

This is an AEM Edge Delivery Services **browser storefront integrating Adobe
Commerce**, not a locally implemented distributed commerce backend. The testable
system here consists of authored-page decoration, commerce integration code,
copied drop-in implementations, and browser persistence/event handling.
Properties about server inventory reservations, payment settlement, or order
durability cannot be established from this repository alone.

The revision names the tracked baseline. The analyzed working tree also contains
pre-existing uncommitted package/lint/ignore changes and an untracked Bombadil
harness. Those inputs were preserved. No production code was changed by this
research.

Discovery used bounded parallel research threads for commerce transitions and
the existing test environment, plus direct core-lifecycle research. The following
12 focus passes consolidate those observations; this was not a 12-agent ensemble.
No remote issue tracker, design repository, or real commerce API was consulted.

## 1. Architecture and data flow

`scripts/scripts.js:267` starts eager loading, lazy loading, then delayed consent
initialization. Eager loading initializes configuration/drop-ins before
`decorateMain`, applies templates, initializes page-specific commerce, then
loads the first section (`scripts/scripts.js:207-235`). `decorateMain` localizes
links and rewrites authored content into auto-blocks **before** section/block
decoration (`scripts/scripts.js:194-201`). A block-only fixture bypassing that
pipeline is not a faithful integration test.

`initializeCommerce` configures separate Core and Catalog Service GraphQL
clients, including store-scoped headers (`scripts/commerce.js:328-340`).
`commerceEndpointWithQueryParams` adds a header-derived cache-busting parameter
(`scripts/commerce.js:622-628`). Imported `@dropins/*` modules implement UI and
client APIs; copied assets under `scripts/__dropins__/` are served code.
The inventory contains 1,861 tracked copied drop-in files and 52 block JS files.
Do not treat their volume as evidence that the remote backend is present.

Commerce transition research traced these boundaries:

- The wrapper initializes authentication and customer pricing context; later
  authentication handlers run asynchronously. Cart import is not awaited
  (`scripts/initializers/index.js:174-217`).
- Copied cart code fetches/merges customer and guest carts on authentication and
  resets on logout (`scripts/__dropins__/storefront-cart/api.js:3,88,113`).
  The wrapper persists IDs observed in cart events
  (`scripts/initializers/index.js:141-145,187-188`).
- Copied checkout code subscribes to cart/auth events and queues mutations,
  while wrapper shipping/billing setters have separate debounces
  (`scripts/__dropins__/storefront-checkout/api.js:14,91,97,276`;
  `blocks/commerce-checkout/containers.js:730-744,770-781`).
- Placement validates forms, optionally awaits card submission, and then places
  the order (`blocks/commerce-checkout/commerce-checkout.js:139-181`).
  Copied order code emits `order/placed` before `cart/reset`
  (`scripts/__dropins__/storefront-order/api.js:243-249`); the wrapper clears
  drafts and transitions to confirmation (`blocks/commerce-checkout/commerce-checkout.js:315-333`).
- Wishlist-to-cart delegates to the cart API, while cart-to-wishlist supplies
  a removal callback (`blocks/commerce-wishlist/commerce-wishlist.js:76-82`;
  `blocks/commerce-cart/commerce-cart.js:235-241`). Cross-service atomicity is not
  established by those callbacks.

  Bounded gap-filling traced the shared implementation at
  `scripts/__dropins__/storefront-wishlist/containers/WishlistItem.js:17`.
  Both directions await destination addition before source removal.
  Wishlist-to-cart catches removal failure and returns false after emitting a
  move alert; cart-to-wishlist emits its add alert before awaiting cart removal.
  The catalog therefore checks actual committed state on both surfaces after
  refresh, not an invented atomic transfer or interpretation of those alerts.

Several copied files are minified into very long lines. Line citations there
identify the containing generated implementation, not a readable one-line
function; wrapper citations provide the narrower integration boundary.

Fragments fetch `*.plain.html`, decorate a detached `main`, and load its sections
before insertion (`blocks/fragment/fragment.js:18-43`). Auto-fragment loading is
scheduled asynchronously without being awaited by `buildAutoBlocks`
(`scripts/scripts.js:120-148`). Widgets load authored HTML, CSS and JavaScript
(`blocks/widget/widget.js:58-80`). Product/category enrichment obtains an index
and fetches matching fragments (`blocks/enrichment/enrichment.js:40-70`).

## 2. State and persistence

| State | Location and scope | Important boundary |
|---|---|---|
| Commerce configuration | `sessionStorage.config`, with `:expiry` | Read/parse/expiry fallback and writes can fail; no external configuration contract was verified. |
| Placeholder resources/pending fetches | `window.placeholders` | Per-document cached promises and merged namespaces; concurrent initializers share it. |
| Enrichment index | `window.index[indexFile]` | A rejected in-flight promise is retained. |
| Consent | `consentGranted` in Commerce module memory | False initially; only an explicit `detail.consented === true` notification accepts. Not persisted. |
| Product/purchase histories | Store-identifier-prefixed `localStorage` | Written independently of consent; not included in recommendations until acceptance. |
| UI/event state | DOM, drop-in APIs, retained event bus, ACDL | Async completions can outlive the user action or identity that initiated them. |

Sources: `scripts/commerce.js:18-27,220-257,410-560,570-595,716-776`.
`trackHistory` keeps the last 20 entries per history on a successful write and
deduplicates viewed SKUs locally; it does not implement cross-tab transactions
(`scripts/commerce.js:737-776`). Corrupt JSON or denied storage access are useful
inputs: the writer does not have the same guarded parsing as the recommendation
readers (`blocks/product-recommendations/product-recommendations.js:53-118`).
This is a risk to investigate, not proof of a shopper-visible failure.

## 3. Concurrency model

The application uses a browser event loop with asynchronous imports, fetches,
promise completion, retained events, timers, observers, and independent
documents/tabs. Relevant races are response/event ordering, not native database
locks or consensus elections.

Recommendation loading serializes renders using `isLoading`, debounces by
300 ms, and remembers forced reloads (`blocks/product-recommendations/product-recommendations.js:145-173,310-336`).
A context change during the first unresolved mount deserves special attention:
`updateContext` requests a forced reload only if `recommendationList` already
exists (`:365-385`). Whether the final list uses the latest context must be
tested; it is not established by the guard alone.

Navigation panels separately track loading, pending toggles and loaded state
(`blocks/header/header.js:290-354`). Product-detail data/validity events can
update the add-to-cart button while its asynchronous click handler is still
pending (`blocks/product-details/product-details.js:246-342`).

## 4. Safety claims to test

- The README and recommendation block documentation claim personal recommendation
  inputs are omitted before acceptance; source constructs those fields
  conditionally (`blocks/product-recommendations/product-recommendations.js:214-219`).
  Check request-construction-time consent, not an invented guarantee that
  already-issued requests can be recalled.
- Placeholder documentation claims deduplication and merging
  (`scripts/commerce.js:391-409`). Test concurrent callers and failure recovery;
  documentation is not evidence that every interleaving succeeds.
- Browser cart/account/order state should match the modeled identity and
  acknowledged backend responses. These are proposed integration contracts,
  not verified guarantees of the absent server.

## 5. Liveness claims to test

Use explicit recovered/healthy dependencies and a bounded quiet window before
requiring settled cart, recommendations, checkout, or panel state. Continuous
partitions cannot reasonably imply frontend availability. A promise completing,
an HTTP 200 response, and a functional UI are different observations.

The framework marks a block `loaded` even after catching its decorator error
(`scripts/aem.js:535-565`). Therefore `data-block-status=loaded` is not a
sufficient readiness or recovery oracle. `scripts/aem.js` is vendored and must
not be edited.

## 6. Local history and confirmed narrow observations

The local history's latest imported change concerns invalid cart image heights.
It was not promoted to a regression property: no relevant incident/repro was
examined, and no remote issues were in scope.

Two isolated, in-memory probes evaluated actual helper source with fake
dependencies, without browser sessions or remote traffic:

- Two sequential `fetchIndex` calls after an injected fetch rejection made
  **one** network attempt and retained the rejected promise
  (`scripts/commerce.js:247-254`). This confirms helper-level retry poisoning
  in the same document. `blocks/enrichment/enrichment.js:40` is a caller.
  It does not prove that the current minimal homepage exhibits the problem.
- Applying `{ phrase: '', currentPage: 1, sort: [], filter: [] }` to an existing
  `?q=old&page=2` URL left the parsed phrase as `"old"`
  (`blocks/product-list-page/search-url.js:138-141`). This confirms the helper
  does not clear an old query. It does not by itself prove a stale response race.

Both observations are recorded as deterministic regression targets, not
reasons to spend most hosted fault-search time on pure functions.

## 7. Existing test strategy

Tracked Cypress tests cover commerce user flows and ACDL events, including
guest/authenticated checkout, wishlist, cart undo, store switching and
recommendation consent/context/storage scenarios. These are examples of existing
coverage, not a claim that the suite passes locally or explores every ordering.

The working tree adds a Bombadil browser harness and local Node policy/checker
tests. See `existing-assertions.md` for the property inventory. Existing temporal
checks can supply workload oracles, but do not constitute a hosted SDK
integration. No hosted Antithesis container setup or SDK output was found.

Important coverage limits found by the harness research:

- Readiness can pass because navigation happens again; badge convergence can
  pass when the cache or badge disappears. Order completion accepts either
  confirmation or a visible server error
  (`test/bombadil/specification.mjs:114-128`;
  `test/bombadil/checkout-specification.mjs:113-127`).
- The order action allows a guarded one-shot offline submission; it does not
  explore retries after ambiguous acceptance
  (`test/bombadil/checkout-order-specification.mjs:7-35`).
- The runner restricts host/path and mutation opt-ins, but requires a hardcoded
  remote sandbox endpoint for mutation mode. These controls are not network
  isolation (`test/bombadil/policy.mjs:18-33,49-109`;
  `test/bombadil/README.md:69-75`).
- The store-switch test is skipped, as is the place-order analytics test
  (`cypress/src/tests/b2c/verifyStoreSwitcher.spec.js:16`;
  `cypress/src/tests/b2c/events/place-order.spec.js:21`). Tags also gate scenarios.
  Cypress retries whole tests twice, not a modeled purchase intent
  (`cypress/cypress.base.config.js:19-22`).
- Request interceptions are often aliases/pass-throughs rather than a fully
  simulated backend, e.g. `cypress/src/support/recsGraphql.js:8-9`.
- `npm run test:bombadil:checks` launches headless browser fixtures as well as
  Node checks (`test/bombadil/cart-cache-property.test.mjs:15-46`). It was not
  run in this research; no storefront/browser/hosted test result is claimed.

## 8. Failure and degradation modes

Prioritize delayed and out-of-order GraphQL replies, application errors with
HTTP 200, lost responses after accepted mutations, identity changes during
requests, optional-content failures, broken/denied browser storage, and
repeated context/consent events during a mount.

`getConfigFromSession` falls back after invalid/expired cache reads, but a failed
fetch or storage write rejects initialization (`scripts/commerce.js:570-595`).
`loadEager` catches initialization failure and invokes an error page without
awaiting it, then continues with the original `main` (`scripts/scripts.js:212-222`).
Test a fresh navigation after dependency recovery rather than assume this
document has automatic initialization retry.

## 9. External dependencies and integration points

Real dependencies include Edge-delivered content/config/placeholders/media,
Commerce Core GraphQL, catalog/discovery/recommendation services, optional
payment SDKs/iframes, and consented analytics. They are **outside the SUT source
scope** even though local integration code references them.

Use deterministic fixture services with synthetic shoppers and products.
Do not point fault workloads at configured live endpoints, analytics collectors,
or payment providers. A fixture proves frontend behavior against its protocol
model, not correctness of an Adobe backend.

## 10. Product workflows and priority

Highest-value workflows are browse/configure/add-to-cart, cart edits, identity
transition, checkout progression, and simulated order acknowledgement.
Recommendation personalization and lazy UI should not break those workflows.
Optional content failures should remain localized rather than make unrelated
commerce unusable.

## 11. Unproven assumptions and readiness

- Authored content/configuration are external deployment inputs. A read-only
  `curl http://localhost:3000/index.plain.html` succeeded during research and
  returned only a heading. This does **not** establish that the local checkout,
  cart, product, or recommendation fixtures are available.
- Currency rounding, backend merge behavior, idempotency, and payment contracts
  require explicit fixture policies; do not infer them from UI labels.
- No local Docker topology or hosted SDK was found. This deliverable is research
  and a deployment **plan**, not a runnable hosted test.
- Clock changes and node termination are not assumed enabled. Any restart/clock
  experiment requires tenant support or an explicit workload-driven equivalent.

## 12. Wildcard: challenge the testing frame

The main SUT executes in Chromium. Platform documentation retrieved through
`snouty docs` states that automatic JavaScript coverage instrumentation targets
Node.js and does not support JavaScript running in a browser. This changes the
economics of hosted testing: do not promise browser branch-guided exploration.
Browser observation hooks and workload-side assertions remain possible, subject
to runtime compatibility confirmation.

This repository already has a browser-oriented Bombadil path. A sensible
first step is to reuse its state/policy checks locally and run a small isolated
hosted feasibility pilot, not to fabricate databases or a three-replica backend
to make the project appear distributed.

Platform-only grounding (not external SUT evidence):
`/docs/reference/sdk/javascript_sdk/`,
`/docs/reference/sdk/fallback/assert/`, and
`/docs/product/writing_tests/test_templates/test_composer_reference/`, retrieved
with `snouty docs` on 2026-11-30. These informed assertion and scheduling
semantics; the scope answer and external SUT reference list remain unchanged.

## Assumptions

- Fixtures preserve the actual authored-markup and import-map boot path.
- Copied production assets are packaged as served; test-only scripts, credentials,
  and research documents are not published as application assets.
- Proposals are contracts to test, not claims that the current code satisfies
  them. No production defects were fixed in this research pass.

## Open Questions

- Is hosted testing worth pursuing given the browser-instrumentation limitation,
  or should the first implementation remain Bombadil-first?
- Which deterministic Commerce protocol model should own cart merge, order
  ambiguity, pricing and payment outcomes?
- Will the hosted environment support the selected Chromium/Bombadil build and
  provide a usable workload SDK or fallback-output path?
- Which additional authored pages should be supplied as checked-in synthetic
  fixtures? Only the minimal homepage was inspected over HTTP.
