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
  .reconcileOrderNoEffect 1, .placeOrder]).orderRequests == 2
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

end Payment
