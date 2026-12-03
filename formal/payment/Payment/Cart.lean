set_option autoImplicit false

/-!
Server-side model of Magento `QuoteManagement::placeOrder` for one cart: a
nonblocking per-cart mutex (`CartMutex`), an active-quote check, order submission,
then quote deactivation. Request IDs are arbitrary, so the result covers retries
and concurrent requests from any number of tabs or devices for the same cart.
`crash` releases the mutex without deactivating the quote (e.g. failure between
order placement and quote save, or lock expiry).
-/

namespace Payment.Cart

structure Cart where
  holder : Option Nat := none
  placed : Bool := false
  active : Bool := true
  orders : Nat := 0
  orderedBy : Option Nat := none
  deriving DecidableEq, Repr

inductive Event where
  | acquire (request : Nat)
  | place (request : Nat)
  | deactivate (request : Nat)
  | release (request : Nat)
  | crash (request : Nat)
  deriving DecidableEq, Repr

def step (c : Cart) : Event -> Cart
  | .acquire r => if c.holder = none then { c with holder := some r, placed := false } else c
  | .place r =>
      if c.holder = some r /\ c.active = true /\ c.placed = false then
        { c with orders := c.orders + 1, placed := true, orderedBy := some r }
      else c
  | .deactivate r =>
      if c.holder = some r /\ c.placed = true then { c with active := false } else c
  | .release r =>
      if c.holder = some r /\ (c.placed = false \/ c.active = false) then
        { c with holder := none, placed := false }
      else c
  | .crash r => if c.holder = some r then { c with holder := none, placed := false } else c

def run (events : List Event) : Cart := events.foldl step {}

def Event.request : Event -> Nat
  | .acquire r | .place r | .deactivate r | .release r | .crash r => r

def Event.isCrash : Event -> Bool
  | .crash _ => true
  | _ => false

def Inv (c : Cart) : Prop :=
  c.orders <= 1
    /\ (c.placed = true -> c.holder ≠ none /\ c.orders = 1)
    /\ (c.orders = 1 -> c.active = false \/ c.placed = true)
    /\ (c.active = false -> c.orders = 1)
    /\ (c.orderedBy = none <-> c.orders = 0)

theorem step_inv (c : Cart) (e : Event) (h : Inv c) (hc : e.isCrash = false) :
    Inv (step c e) := by
  obtain ⟨holder, placed, active, orders, orderedBy⟩ := c
  obtain ⟨h1, h2, h3, h4, h5⟩ := h
  cases e <;> simp only [Event.isCrash] at hc <;> simp only [step]
  all_goals
    split
    all_goals
      refine ⟨?_, ?_, ?_, ?_, ?_⟩ <;> cases placed <;> cases active <;>
        simp only [Bool.false_eq_true, Bool.true_eq_false] at * <;> grind

theorem orders_mono (c : Cart) (e : Event) : c.orders <= (step c e).orders := by
  cases e <;> simp only [step] <;> split <;> simp

theorem fold_inv (events : List Event) (c : Cart) (h : Inv c)
    (hc : forall e, e ∈ events -> e.isCrash = false) : Inv (events.foldl step c) := by
  induction events generalizing c with
  | nil => exact h
  | cons e rest ih =>
    exact ih (step c e) (step_inv c e h (hc e (by simp)))
      (fun x hx => hc x (by simp [hx]))

theorem at_most_one_order_per_cart (events : List Event)
    (hc : forall e, e ∈ events -> e.isCrash = false) : (run events).orders <= 1 :=
  (fold_inv events {} (by simp [Inv]) hc).1

-- A place attempt rejected because the cart is inactive (CART_NOT_ACTIVE) implies an
-- order already exists for this cart.
theorem cart_not_active_implies_order (events : List Event)
    (hc : forall e, e ∈ events -> e.isCrash = false) (h : (run events).active = false) :
    (run events).orders = 1 :=
  (fold_inv events {} (by simp [Inv]) hc).2.2.2.1 h

-- Releasing the mutex after placement without deactivating the cart permits a second order.
example : (run [.acquire 1, .place 1, .crash 1, .acquire 2, .place 2]).orders = 2 := by
  decide

end Payment.Cart
