import Payment.Model

namespace Payment

#guard (run [.submit, .submit]).paymentRequests == 1
#guard (run [.submit, .placeOrder]).orderRequests == 0
#guard (run [.submit, .paymentTimeout 1, .submit]).paymentRequests == 1
#guard (run [.submit, .paymentTimeout 1, .reconcilePaymentOK 1, .placeOrder]).orderRequests == 1
#guard (run [.submit, .paymentTimeout 1, .reconcilePaymentNoEffect 1, .submit]).paymentRequests == 2
#guard (run [.submit, .paymentNoEffect 1, .submit, .paymentOK 1]).phase == .paying
#guard (run [.submit, .paymentOK 1, .placeOrder, .placeOrder]).orderRequests == 1
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1, .placeOrder]).orderRequests == 1
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1,
  .reconcileOrderNoEffect 1, .placeOrder]).orderRequests == 1
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1,
  .reconcileOrderNoEffect 1, .paymentValid 1, .placeOrder]).orderRequests == 2
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderNoEffect 1,
  .paymentVoided 1, .submit]).paymentRequests == 2
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1,
  .orderCartInactive 1, .placeOrder]).orderRequests == 1
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1,
  .orderCartInactive 1]).phase == .confirmed
#guard (run [.submit, .paymentOK 1, .placeOrder, .orderTimeout 1,
  .reconcileOrderOK 1, .submit, .placeOrder]).phase == .confirmed

-- A deliberately weakened timeout policy permits a second uncertain payment request.
private def unsafeStep (s : State) (event : Event) : State :=
  match s.phase, event with
  | .paying, .paymentTimeout _ => { s with phase := .ready }
  | _, _ => step s event

example :
    let s := [Event.submit, .paymentTimeout 1, .submit].foldl unsafeStep initial
    s.paymentRequests > s.paymentNoEffects + 1 := by
  decide

-- Treating CART_NOT_ACTIVE as no-effect would permit an order request for a cart that
-- already has an order.
private def cartInactiveAsNoEffect (s : State) (event : Event) : State :=
  match event with
  | .orderCartInactive request => step s (.orderNoEffect request)
  | _ => step s event

example :
    let s := [Event.submit, .paymentOK 1, .placeOrder, .orderCartInactive 1,
      .paymentValid 1, .placeOrder].foldl cartInactiveAsNoEffect initial
    s.orderRequests = 2 /\ s.phase = .ordering := by
  decide

end Payment
