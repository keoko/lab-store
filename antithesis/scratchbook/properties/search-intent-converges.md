# search-intent-converges

## Evidence and focus

`blocks/product-list-page/product-list-page.js:60-99` initializes search from the
URL. `:197-225` subscribes to result events for summary/URL updates.
`blocks/product-list-page/search-url.js:115-127,137-155` parses and writes state.
Focuses: response ordering, replay/navigation, protocol contracts.

## Confirmed narrow reproduction

The actual URL helper was evaluated in a Node VM with a synthetic
`http://fixture.invalid/search?q=old&page=2` URL. Applying an empty phrase and
page 1 produced:

```json
{"scenario":"clear search phrase after existing nonempty query","expectedPhrase":"","actualPhrase":"old"}
```

This is a deterministic empty-query serialization observation. It is not a
demonstration that the drop-in accepts stale responses out of order.

## Scenario and oracle

Give each accepted synthetic search intent an increasing generation and known
result marker. Issue A then B, delay responses in different orders, clear the
phrase, then settle. Compare final visible marker and parsed URL against B/the
last explicit accepted intent. Test reload/back-forward as separate sequences.
The backend's ranking algorithm is not part of this oracle.

## Instrumentation and coverage

Hosted generation checker missing (`existing-assertions.md`). Capture request
intent at the frontend boundary and actual responses in the fixture, plus
rendered markers. Keep the empty-query case as a deterministic regression.
Existing Cypress product-search/list tests are example-based coverage.

## Assumptions

Fixture filtering/ranking is deliberately simple and independent of the UI.
The final successful search is allowed to be empty.

## Open Questions

None for fixture-defined intent/result generations.
