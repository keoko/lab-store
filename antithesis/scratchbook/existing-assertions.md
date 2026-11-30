---
sut_path: /Users/cabre/code/lab-store
commit: b015506915bdd4976b7b789d0d84c4b1e71c56c0
updated: 2026-11-30
external_references: []
---

# Existing assertions

## Summary

Scope answer, verbatim: "Just this directory".

The working tree contains **Bombadil browser properties**, but the scan found no
hosted Antithesis SDK assertion calls, declaration/evaluation JSONL, or
`setup_complete` integration. These are different integration surfaces: the
presence of `@antithesishq/bombadil` does not mean hosted SDK reporting exists.

The revision above identifies the tracked baseline, **not a clean checkout**.
`test/bombadil/` is untracked; `package.json`, its lockfile, `.eslintrc.js`,
`.gitignore`, and `.hlxignore` already had modifications before this research.
Existing local work was read as input and not changed.

## Scan

Inspected JavaScript, MJS, TypeScript, TSX, JSON, YAML and Markdown sources for
Antithesis imports, assertion spellings, `antithesis_assert`,
`ANTITHESIS_OUTPUT_DIR`, and `setup_complete`. The application scan included
`scripts/`, copied drop-ins in `scripts/__dropins__/`, `blocks/`, and the local
`test/` tree. Existing research output was absent at the start; this scratchbook
must be excluded from a future assertion scan to avoid counting its examples.
No test results establish absence of code outside this directory.

## Existing Bombadil properties

These are exported temporal formulas, not SDK assertion message strings.
Their canonical identifiers are the export names; there are no SDK messages
to inventory.

| Source | Export | Existing check |
|---|---|---|
| `test/bombadil/specification.mjs:13-16` | `noUncaughtExceptions`, `noUnhandledPromiseRejections` | Re-exported Bombadil browser defaults; their implementation is external to these specification files. |
| `test/bombadil/specification.mjs:20` | `noConsoleErrors` | Always no unexpected captured console errors. |
| `test/bombadil/specification.mjs:112` | `staysWithinPilot` | Always remain within the pilot policy. |
| `test/bombadil/specification.mjs:114-117` | `pageBecomesUsable` | Within 15 seconds, readiness OR another URL change; navigation can satisfy the formula without ready controls. |
| `test/bombadil/specification.mjs:119` | `cartCacheIsConsistent` | No malformed cache, with eventual cart consistency within three seconds. |
| `test/bombadil/specification.mjs:123-128` | `cartBadgeEventuallyAgrees` | Within three seconds, agreement OR disappearance of cache/badge; presence is not required. |
| `test/bombadil/cart-only-specification.mjs:17` | `staysOnCart` | Always remain on `/cart`. |
| `test/bombadil/checkout-specification.mjs:109` | `staysInCheckoutFlow` | Always stay within the checkout-flow policy. |
| `test/bombadil/checkout-specification.mjs:113-119` | `checkoutBecomesUsable` | Within 20 seconds, route readiness OR a path change. Checkout readiness accepts an email/shipping input. |
| `test/bombadil/checkout-specification.mjs:121` | `atMostOneTestOrder` | Observed order count is at most one. |
| `test/bombadil/checkout-specification.mjs:123-127` | `orderAttemptCompletes` | Attempt marker implies confirmation OR visible server error within 30 seconds; not necessarily successful order creation. |

Other specifications compose or re-export these checks and add actions. The
inventory above does not imply they ran against a browser during this research,
nor that the observed order count proves backend exactly-once processing.

The local `npm run test:bombadil:checks` command is not purely a Node unit
check: `test/bombadil/cart-cache-property.test.mjs:15-46` writes temporary
fixtures/traces and launches headless Bombadil browsers. It was not run during
the read-only research. The only executed behavior probes were the isolated
helper evaluations documented in `sut-analysis.md`.

## Instrumentation implications

All hosted assertions proposed in the catalog are **missing**. Some underlying
checks are **partially present as Bombadil properties**, identified per evidence
file. Existing event-bus payloads and ACDL state are observations, not assertions.
Do not duplicate a Bombadil property without first evaluating whether its oracle
can be reused in an isolated workload.

Browser-side hooks suggested in this research are proposed test observation
hooks, not a claim that hosted browser JavaScript coverage instrumentation is
available. Use a workload-side bridge and a supported SDK or fallback JSONL.
Never edit vendored `scripts/aem.js` to add hooks.

## Assumptions

- Generated drop-ins served from this tree are part of the observable frontend;
  Commerce server implementations are not.
- The untracked harness remains available to a later implementer; packaging it
  into a reproducible image is separate work.

## Open Questions

- Hosted JavaScript SDK access and Chromium/Bombadil runtime compatibility need
  confirmation before implementing the container workload.
