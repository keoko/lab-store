import Std

set_option autoImplicit false

namespace Payment

inductive Phase where
  | ready
  | paying
  | paymentUnknown
  | prepared
  | revalidating
  | ordering
  | orderUnknown
  | confirmed
  deriving DecidableEq, Repr

structure State where
  phase : Phase := .ready
  paymentRequests : Nat := 0
  paymentNoEffects : Nat := 0
  paymentVoids : Nat := 0
  orderRequests : Nat := 0
  orderNoEffects : Nat := 0
  paymentConfirmed : Bool := false
  deriving DecidableEq, Repr

inductive Event where
  | submit
  | paymentOK (request : Nat)
  | paymentNoEffect (request : Nat)
  | paymentTimeout (request : Nat)
  | reconcilePaymentOK (request : Nat)
  | reconcilePaymentNoEffect (request : Nat)
  | paymentValid (request : Nat)
  | paymentVoided (request : Nat)
  | placeOrder
  | orderOK (request : Nat)
  | orderNoEffect (request : Nat)
  | orderTimeout (request : Nat)
  | reconcileOrderOK (request : Nat)
  | reconcileOrderNoEffect (request : Nat)
  | orderCartInactive (request : Nat)
  deriving DecidableEq, Repr

-- NoEffect is authoritative evidence of no side effect, not a network exception.
-- PaymentValid/PaymentVoided are authoritative payment-order status lookups.
-- OrderCartInactive (CART_NOT_ACTIVE) is evidence of an existing order, never no-effect.
def step (s : State) (event : Event) : State :=
  match s.phase, event with
  | .ready, .submit =>
      { s with phase := .paying, paymentRequests := s.paymentRequests + 1 }
  | .paying, .paymentOK request
  | .paymentUnknown, .paymentOK request
  | .paymentUnknown, .reconcilePaymentOK request =>
      if request = s.paymentRequests then
        { s with phase := .prepared, paymentConfirmed := true }
      else s
  | .paying, .paymentNoEffect request
  | .paymentUnknown, .reconcilePaymentNoEffect request =>
      if request = s.paymentRequests then
        { s with phase := .ready, paymentNoEffects := s.paymentNoEffects + 1 }
      else s
  | .paying, .paymentTimeout request =>
      if request = s.paymentRequests then { s with phase := .paymentUnknown } else s
  | .prepared, .paymentVoided request
  | .revalidating, .paymentVoided request =>
      if request = s.paymentRequests then
        { s with phase := .ready, paymentVoids := s.paymentVoids + 1,
                 paymentConfirmed := false }
      else s
  | .revalidating, .paymentValid request =>
      if request = s.paymentRequests then { s with phase := .prepared } else s
  | .prepared, .placeOrder =>
      { s with phase := .ordering, orderRequests := s.orderRequests + 1 }
  | .ordering, .orderOK request
  | .orderUnknown, .orderOK request
  | .orderUnknown, .reconcileOrderOK request
  | .ordering, .orderCartInactive request
  | .orderUnknown, .orderCartInactive request =>
      if request = s.orderRequests then { s with phase := .confirmed } else s
  | .ordering, .orderNoEffect request
  | .orderUnknown, .reconcileOrderNoEffect request =>
      if request = s.orderRequests then
        { s with phase := .revalidating, orderNoEffects := s.orderNoEffects + 1 }
      else s
  | .ordering, .orderTimeout request =>
      if request = s.orderRequests then { s with phase := .orderUnknown } else s
  | _, _ => s

def initial : State := {}

def run (events : List Event) : State :=
  events.foldl step initial

def Safe (s : State) : Prop :=
  match s.phase with
  | .ready =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = false
  | .paying | .paymentUnknown =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = false
  | .prepared | .revalidating =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = true
  | .ordering | .orderUnknown | .confirmed =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ s.orderRequests = s.orderNoEffects + 1 /\ s.paymentConfirmed = true

end Payment
