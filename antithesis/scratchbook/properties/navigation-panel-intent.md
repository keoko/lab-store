# navigation-panel-intent

## Evidence and focus

`blocks/header/header.js:290-317` manages busy/loading/loaded state and applies
pending toggles in `finally`. `:319-331` queues toggle intent during load.
`:333-354` lazily fetches the mini-cart fragment, toggles it, then updates
`aria-expanded`. Focuses: concurrency, lifecycle, accessible state consistency.

## Scenario and oracle

Delay the mini-cart fragment, send real open/close/open input, then settle the
request. Record actual user input rather than infer intent from the current
panel class, because repeated toggle buttons may compute state from stale DOM.
At quiescence compare intended visibility, panel class, `aria-expanded`, busy
state, and the number of appended fragment instances. Use a successful final
load after testing failure; do not equate perpetual dependency failure with a
contract violation.

## Instrumentation and coverage

Missing hosted assertion (`existing-assertions.md`). A DOM/input bridge and
fixture response controls can observe the contract without production changes.
The test needs a full header/nav fragment fixture, not an isolated panel div.

## Assumptions

The final intent is explicitly identified by the workload and the final
fragment is valid. Keyboard/click paths should share the same intent model.

## Open Questions

None for final successful loading and explicit toggle intent.
