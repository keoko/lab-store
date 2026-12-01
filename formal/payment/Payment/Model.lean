import Std

set_option autoImplicit false

namespace Payment

inductive Phase where
  | ready
  | paying
  | paymentUnknown
  | prepared
  | ordering
  | orderUnknown
  | confirmed
  deriving DecidableEq, Repr

structure State where
  phase : Phase := .ready
  paymentRequests : Nat := 0
  paymentNoEffects : Nat := 0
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
  | placeOrder
  | orderOK (request : Nat)
  | orderNoEffect (request : Nat)
  | orderTimeout (request : Nat)
  | reconcileOrderOK (request : Nat)
  | reconcileOrderNoEffect (request : Nat)
  deriving DecidableEq, Repr

-- NoEffect is authoritative evidence of no side effect, not a network exception.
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
  | .prepared, .placeOrder =>
      { s with phase := .ordering, orderRequests := s.orderRequests + 1 }
  | .ordering, .orderOK request
  | .orderUnknown, .orderOK request
  | .orderUnknown, .reconcileOrderOK request =>
      if request = s.orderRequests then { s with phase := .confirmed } else s
  | .ordering, .orderNoEffect request
  | .orderUnknown, .reconcileOrderNoEffect request =>
      if request = s.orderRequests then
        { s with phase := .prepared, orderNoEffects := s.orderNoEffects + 1 }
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
      s.paymentRequests = s.paymentNoEffects
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = false
  | .paying | .paymentUnknown =>
      s.paymentRequests = s.paymentNoEffects + 1
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = false
  | .prepared =>
      s.paymentRequests = s.paymentNoEffects + 1
        /\ s.orderRequests = s.orderNoEffects /\ s.paymentConfirmed = true
  | .ordering | .orderUnknown | .confirmed =>
      s.paymentRequests = s.paymentNoEffects + 1
        /\ s.orderRequests = s.orderNoEffects + 1 /\ s.paymentConfirmed = true

end Payment
