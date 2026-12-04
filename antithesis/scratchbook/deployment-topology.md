---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Minimal isolated deployment plan

## Summary

Scope answer, verbatim: "Just this directory".

**Proposed, not built or run.** There is no existing hosted Docker deployment
to reuse in this tree. Start with three single-replica containers:

```text
workload (controller + Chromium executing the frontend)
    | HTTP(S): documents, modules, config, fragments, placeholders
    +------------------------------------------------------> storefront
    | HTTP(S): Core/catalog/recommendations/payment-fixture protocol
    +------------------------------------------------------> commerce-fixture
    | test-only control/oracle: delays, generation IDs, synthetic ledger
    +------------------------------------------------------> commerce-fixture
```

The browser executes the SUT; `storefront` serves it. This distinction matters:
instrumenting the static server does not instrument the browser application.
No database, replica set, real Commerce deployment, separate analytics
container, or external payment sandbox is necessary for the frontend pilot.

## Components

| Container | Role | Image source / process | Connections / replicas |
|---|---|---|---|
| `storefront` | Service and content fixture | New image to create, based on a digest-pinned small HTTP server image; one server serves the exact local JS/CSS/import-map assets plus synthetic HTML/config/placeholders/media. | Browser-facing test origin; one replica. No upstream proxy. |
| `commerce-fixture` | Dependency and independent oracle | New image to create, digest-pinned Node runtime or another supported lightweight service; one fixture-server process implements the needed GraphQL operations and test control API. | Browser-facing API origin with explicit CORS; private control/oracle routes for workload; one replica. |
| `workload` | Client and location of browser SUT execution | New image to create with digest-pinned Linux Chromium/browser dependencies and a pinned controller. Prefer adapting the existing Bombadil state/policy logic; verify its external-controller/reporting interface before selecting it as the hosted command engine. | Both services only. One controller owns one browser profile and launches Chromium as a child. Additional isolated contexts/tabs are workload actions, not service replicas. |

Image tags/digests and the exact supported Linux browser build are unresolved
implementation inputs; do not treat these descriptions as tested images.

## Frontend packaging and authored content

Package the **served copied assets**, not only npm package sources.
`README.md` documents that lifecycle scripts are disabled and
`npm run install:dropins` explicitly copies/overrides assets when needed.
There is no application bundle build requirement just to serve existing assets;
there is a commerce asset-copy/update workflow.

Supply synthetic authored fixtures for product details, product listing/search,
cart, checkout, confirmation, account/login, header/nav, mini-cart, optional
fragments, recommendation units and the initialization error page. Use the
normal `head.html` import map and `scripts/scripts.js` boot path. Preserve
auto-blocking and missing/extra-cell variants; never bypass them by supplying
already decorated DOM as the only fixture.

The existing local server returned a minimal heading from
`/index.plain.html`; this is insufficient proof that these pages exist. Do not
rely on that host process, DA, preview content, or public CDNs in the image.
Version all synthetic fixtures with the workload.

Generate a **test-image overlay** of configuration/headers/CSP pointing only to
the fixture origins, with fake public API keys and no real credentials. Preserve
the mechanisms being tested; do not disable origin or checkout guards merely
to make a test work. Verify CSP, import-map and CORS behavior using the packaged
page before `setup_complete`.

All research files are Markdown and fall under `.hlxignore`'s existing `*.md`
rule. Future workload/config/fixture files need explicit serving exclusions;
do not assume a directory called `antithesis/` is private.

## Fixture protocol and independent state

Implement only operations required by the selected pilot properties, derived
from the wrappers and actual copied client operations. Return valid protocol
shapes, including application errors delivered with HTTP 200. Support synthetic
catalog products, variant/stock cases, anonymous/authenticated carts,
address/shipping selections, consented recommendations, and fake orders.

The fixture must maintain an independent, append-only logical operation ledger:
request ID, principal/cart ID, accepted sequence, resulting revision and fake
order outcome. UI localStorage and event-bus payloads must not be the only
source of truth. Include accepted-write/lost-response scenarios without
inventing a server idempotency guarantee.

Use explicit request schedules to hold/release/reject responses and synthetic
context events to trigger frontend interleavings. Network faults alone do not
produce malformed JSON, GraphQL errors, duplicate user actions, or storage
denial. Keep oracle/control reads from mutating fixture state. If they fail
during active faults, record "unknown" and retry in the quiet phase; do not
translate an unavailable oracle into an application safety violation.

No persistent database is required for the initial network-fault pilot.
If later enabling fixture restarts, preserve the oracle ledger in a declared
durable volume or explicitly reseed and start a new scenario epoch. Do not
claim acknowledged order durability across a deliberately erased fixture.

## Workload lifecycle and SDK reporting

1. Entrypoint starts/attaches the browser, waits for both services, loads a
   synthetic page, validates usable controls, and initializes assertion
   declarations and the observation bridge.
2. Entrypoint emits `setup_complete` **before** any test-template command.
   The documented fallback is one JSONL line
   `{"antithesis_setup":{"status":"complete"}}` in
   `$ANTITHESIS_OUTPUT_DIR/sdk.jsonl`. Keep the controller available afterward.
3. Use a monolithic `singleton_driver_frontend` first, with internal action
   scheduling and one owned browser profile. Put it in
   `/opt/antithesis/test/v1/storefront/`; it must be executable with a shebang.
   Do not assume singleton and parallel/serial drivers share the same timeline.
4. An `eventually_quiet_state` command can check outstanding operation records
   after faults stop. Because `eventually_` kills running commands, the browser
   owner/ledger must survive command termination, e.g. owned by the container
   entrypoint controller. Do not attach this checker to a browser owned solely
   by the killed driver process.
5. Prefix support modules/directories inside the template with `helper_`.
   A `first_` command may reset/seed a scenario, but cannot emit readiness.

Select an available supported SDK for workload reporting, or use documented
fallback assertion declaration/evaluation JSONL. Fallback declarations at
startup and unique stable assertion IDs are mandatory design work, not
implemented in the existing Bombadil exports. A browser observation bridge
must carry outcomes to the controller; do not write SDK files from browser JS.

Register recovery obligations in controller-owned state **before** starting
each operation/render, preserve them across navigation, and evaluate them even
when no success callback arrives. Track frontend API promise lifetimes separately
from fixture commit/response-send times. The initial pilot is single-tab;
shared-profile multi-tab epoch propagation is deferred, not simulated by
independent isolated contexts.

Platform docs consulted through `snouty docs` on 2026-11-30:
`/docs/reference/sdk/javascript_sdk/`,
`/docs/reference/sdk/fallback/assert/`,
`/docs/reference/sdk/fallback/lifecycle/`, and
`/docs/product/writing_tests/test_templates/test_composer_reference/`.
The JavaScript SDK page says to contact Antithesis about availability and
explicitly excludes automatic browser-JavaScript coverage instrumentation.
Fallback reporting avoids guessing a public Node SDK package, but does not
remove the need to verify Chromium/container compatibility.

## Fault matrix and limits

| Failure | How to exercise | Scope / caveat |
|---|---|---|
| Content or API delays/partitions | Fault browser-to-service network links independently. | Three containers separate content failure from API failure. |
| Error replies, lost acknowledged responses, reorderings | Fixture application controls and driver actions. | Record exact accepted operation and response generations. |
| Stale events, repeated clicks, consent changes | Browser-side synthetic-fixture actions. | Preserve actual DOM actionability checks. |
| Malformed/denied storage | Explicit context setup/browser hooks. | Not equivalent to server disk faults. |
| Browser/controller throttling/hangs | Supported node faults. | Browser and workload share a fate; not a claim of independent browser/controller fault isolation. |
| Container restarts | Only after tenant enablement or an explicit controlled restart design. | Browser-profile persistence and oracle epoch must be specified first. Disabled in the initial pilot. |
| Clock expiry/jumps | Only after tenant clock-fault availability is confirmed. | Initial properties do not depend on clock-jitter availability. |

Use a terminal `eventually_` recovery window or supported mid-run stop-faults
mechanism before liveness deadlines. The initial proposed quiet budget is
30 seconds after dependencies become healthy, not a production latency claim.
Allow reactivation/readiness time after a hang; evaluate the catalog's explicit
fresh-navigation preconditions where applicable.

## Isolation and rollout gates

- Deny outbound network except the two synthetic services; intercept analytics
  and fake payment scripts/iframes locally. No real orders, email or payment.
- Origin checks must be verified for the hosted fixture origin. Do not broaden
  allowlists to all URLs or reuse real shopper browser profiles.
- Start with deterministic policy/unit cases and the smallest cart/context
  scenarios. Confirm useful signal before expanding checkout.
- Do not launch a hosted run until image reproducibility, browser support,
  declarations/report output and independent oracle behavior are demonstrated.

## Existing harness adaptation gate

The current Bombadil runner is **not directly compatible** with this isolated
Compose-style naming. `test/bombadil/policy.mjs:18-25` accepts only localhost or
127.0.0.1, and `:28-33` requires the configured endpoint to equal a hardcoded
remote sandbox. An isolated mode needs an explicit fixed fixture-origin policy,
not just a new `/config.json`. Options are a localhost-facing test proxy or an
exact allowlist for the internal test origins; either is new harness work.
Keep existing live-sandbox mutation guards intact outside that mode.

The current one-shot order guard only permits a synthetic guest with offline
`checkmo` payment (`test/bombadil/checkout-policy.mjs:10-30`). A fake-card
scenario and ambiguous-response retry scenario therefore require separate
isolated-only actions and guards. Do not silently reuse the live order driver.
Current traces can contain cart identifiers and screenshots; use synthetic
identities and define artifact retention for the pilot.

## Assumptions

The plan tests frontend behavior against a protocol model, not server-side
Commerce correctness. All three images and fixture services still need to be
implemented in a separate task.

## Open Questions

- Which Linux browser/controller combination is supported in the tenant?
- Can the existing Bombadil controller be safely driven/reported from the test
  template, or should its pure checkers be reused by a different controller?
- Which merge, pricing, ambiguous-order and fake-payment contracts should the
  fixture model? Resolve the catalog's property-specific questions first.
- Are termination or clock faults desired and enabled? Neither is required by
  the initial pilot.
