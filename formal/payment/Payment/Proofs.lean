import Payment.Model

set_option autoImplicit false

namespace Payment

theorem initial_safe : Safe initial := by
  simp [Safe, initial]

theorem step_safe (s : State) (event : Event) (h : Safe s) :
    Safe (step s event) := by
  cases s with
  | mk phase payments paymentFailures paymentVoids orders orderFailures paymentConfirmed =>
    cases phase <;> cases event <;> simp only [step]
    all_goals first | (split <;> simp_all [Safe] <;> omega) | simp_all [Safe]

theorem fold_safe (events : List Event) (s : State) (h : Safe s) :
    Safe (events.foldl step s) := by
  induction events generalizing s with
  | nil => exact h
  | cons event rest ih => exact ih (step s event) (step_safe s event h)

theorem all_traces_safe (events : List Event) : Safe (run events) :=
  fold_safe events initial initial_safe

theorem at_most_one_unaccounted_payment (events : List Event) :
    (run events).paymentNoEffects + (run events).paymentVoids <= (run events).paymentRequests
      /\ (run events).paymentRequests
        <= (run events).paymentNoEffects + (run events).paymentVoids + 1 := by
  have h := all_traces_safe events
  cases phase : (run events).phase <;> simp_all [Safe] <;> omega

theorem at_most_one_unaccounted_order (events : List Event) :
    (run events).orderNoEffects <= (run events).orderRequests
      /\ (run events).orderRequests <= (run events).orderNoEffects + 1 := by
  have h := all_traces_safe events
  cases phase : (run events).phase <;> simp_all [Safe] <;> omega

theorem order_requires_payment_confirmation (events : List Event)
    (h : (run events).orderRequests > (run events).orderNoEffects) :
    (run events).paymentConfirmed = true := by
  have safe := all_traces_safe events
  cases phase : (run events).phase <;> simp_all [Safe] <;> omega

theorem submit_is_idempotent (s : State) :
    step (step s .submit) .submit = step s .submit := by
  cases phase : s.phase <;> simp [step, phase]

theorem place_order_is_idempotent (s : State) :
    step (step s .placeOrder) .placeOrder = step s .placeOrder := by
  cases phase : s.phase <;> simp [step, phase]

theorem ambiguous_payment_blocks_retry (s : State) (h : s.phase = .paymentUnknown) :
    step s .submit = s := by
  simp [step, h]

theorem ambiguous_order_blocks_retry (s : State) (h : s.phase = .orderUnknown) :
    step s .placeOrder = s /\ step s .submit = s := by
  simp [step, h]

theorem stale_payment_success_ignored (s : State) (request : Nat)
    (h : Not (request = s.paymentRequests)) : step s (.paymentOK request) = s := by
  cases phase : s.phase <;> simp [step, phase, h]

theorem stale_order_success_ignored (s : State) (request : Nat)
    (h : Not (request = s.orderRequests)) : step s (.orderOK request) = s := by
  cases phase : s.phase <;> simp [step, phase, h]

-- After an order no-effect the prepared payment may have expired or been voided,
-- so neither payment nor order can be resubmitted until an authoritative lookup.
theorem order_retry_requires_payment_lookup (s : State) (h : s.phase = .revalidating) :
    step s .placeOrder = s /\ step s .submit = s := by
  simp [step, h]

theorem order_no_effect_does_not_reuse_payment (s : State) (request : Nat)
    (h : s.phase = .ordering) (hr : request = s.orderRequests) :
    (step s (.orderNoEffect request)).phase = .revalidating := by
  simp [step, h, hr]

theorem cart_inactive_is_not_no_effect (s : State) (request : Nat) :
    (step s (.orderCartInactive request)).orderNoEffects = s.orderNoEffects := by
  cases phase : s.phase <;> simp [step, phase] <;> split <;> rfl

theorem cart_inactive_never_permits_retry (s : State) (request : Nat)
    (h : s.phase = .ordering \/ s.phase = .orderUnknown) (hr : request = s.orderRequests)
    (event : Event) :
    step (step s (.orderCartInactive request)) event = step s (.orderCartInactive request) := by
  rcases h with h | h <;> simp [step, h, hr]

theorem confirmed_is_terminal (s : State) (event : Event) (h : s.phase = .confirmed) :
    step s event = s := by
  cases event <;> simp [step, h]

end Payment
