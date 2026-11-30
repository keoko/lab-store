# index-retry-recovers

## Evidence and focus

`scripts/commerce.js:220-257` stores an in-flight index promise and returns it
to later callers. There is no rejection cleanup before reuse.
`blocks/enrichment/enrichment.js:40` calls the helper and `:73-77` catches failure
and removes its own wrapper. Focuses: recovery, caching, explicit retry.

## Confirmed narrow reproduction

During research, Node VM evaluated the actual `fetchIndex` function source with
an empty `window` and a fake `fetch` that rejects. Two sequential calls, both
caught, produced:

```json
{"scenario":"two sequential fetchIndex calls after rejected fetch","networkRequests":1,"cachedRejectedPromise":true}
```

No remote service was involved. This rules out service configuration as the
cause of the cached rejected promise. It proves helper behavior, not a deployed
enrichment/UI incident.

## Scenario and oracle

Reject the first call, switch the synthetic service to a valid index response,
then explicitly call `fetchIndex` again in the same document. Require a second
request and successful data matching that fixture. Do not expect a removed
enrichment block to spontaneously reinstall itself.

## Instrumentation and coverage

Missing assertion and direct recovery checker (`existing-assertions.md`).
Add a deterministic source-level/helper regression before fault exploration;
the known two-call case does not need hosted search to discover it.

## Assumptions

The property proposes recovery on a later explicit call. Current source is
expected to fail until changed in a separate implementation task.

## Open Questions

None for the helper-level contract.
