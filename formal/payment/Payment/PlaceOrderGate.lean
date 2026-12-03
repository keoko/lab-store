set_option autoImplicit false

/-!
# Place Order gate

What the shopper sees in the email and shipping forms should be what the cart holds
when `placeOrder` is sent. Values are abstracted to numbers. This is modeled on the
checkout drop-in's `PlaceOrder`, `LoginForm` and shipping form:

- Typing starts a one-second debounce (`pending`); when it fires (`fire`), the save
  joins the checkout update queue, which the server applies in order (`process`).
- A valid shipping input also sets the address lock until that save completes.
  Email input does not; leaving the email field (`press` on the button) flushes its
  pending save into the queue instead.
- The button is disabled while the queue is busy or the lock is set, as of the last
  render (`render`). Releasing the button sends `placeOrder` if it was enabled and
  every form is valid. `placeOrder` does not go through the checkout queue.

Timing assumption (`Allowed`): there is a render between the last state change and
the release; a human press-and-release takes longer than one frame.
-/

namespace Checkout.PlaceOrderGate

inductive Field where
  | email
  | shipping
  deriving DecidableEq, Repr

structure Input where
  shown : Nat := 0
  valid : Bool := true
  pending : Option Nat := none
  deriving DecidableEq, Repr

structure S where
  email : Input := {}
  shipping : Input := {}
  serverEmail : Nat := 0
  serverShipping : Nat := 0
  queue : List (Field × Nat) := []
  -- The button's disabled state as of the last render.
  disabled : Bool := false
  -- Whether the state changed since the last render.
  dirty : Bool := false
  -- The button is held down; focus has left the email field.
  pressed : Bool := false
  -- Whether the cart matched the forms when placeOrder was sent, if it was.
  placed : Option Bool := none
  deriving DecidableEq, Repr

inductive Event where
  | type (field : Field) (value : Nat) (valid : Bool)
  | fire (field : Field)
  | process
  | render
  | press
  | release
  deriving DecidableEq, Repr

def S.input (s : S) : Field -> Input
  | .email => s.email
  | .shipping => s.shipping

def S.setInput (s : S) : Field -> Input -> S
  | .email, i => { s with email := i }
  | .shipping, i => { s with shipping := i }

def S.server (s : S) : Field -> Nat
  | .email => s.serverEmail
  | .shipping => s.serverShipping

def S.save (s : S) : Field × Nat -> S
  | (.email, v) => { s with serverEmail := v }
  | (.shipping, v) => { s with serverShipping := v }

-- The address lock: a valid shipping input is pending or its save is queued.
def S.locked (s : S) : Bool :=
  s.shipping.pending.isSome || s.queue.any (fun r => r.1 == .shipping)

def S.shouldDisable (s : S) : Bool := !s.queue.isEmpty || s.locked

-- Typing: shipping keeps an earlier valid pending value on invalid input; email
-- always restarts its debounce and validates when it fires.
def typeInput (f : Field) (i : Input) (v : Nat) (ok : Bool) : Input :=
  match f with
  | .email => { shown := v, valid := ok, pending := some v }
  | .shipping => { shown := v, valid := ok, pending := if ok then some v else i.pending }

-- An invalid email is dropped when its debounce fires; shipping saves whatever valid
-- value was pending.
def flushEmail (s : S) : S :=
  match s.email.pending with
  | none => s
  | some v =>
      let t := { s with email := { s.email with pending := none } }
      if s.email.valid then { t with queue := t.queue ++ [(.email, v)] } else t

def flushShipping (s : S) : S :=
  match s.shipping.pending with
  | none => s
  | some v => { s with shipping := { s.shipping with pending := none },
                       queue := s.queue ++ [(.shipping, v)] }

def flush (s : S) : Field -> S
  | .email => flushEmail s
  | .shipping => flushShipping s

def step (s : S) : Event -> S
  | .type f v ok => { s.setInput f (typeInput f (s.input f) v ok) with dirty := true }
  | .fire f => { flush s f with dirty := true }
  | .process =>
      match s.queue with
      | [] => s
      | r :: rest => { (s.save r) with queue := rest, dirty := true }
  | .render => { s with disabled := s.shouldDisable, dirty := false }
  | .press => { flushEmail s with pressed := true, dirty := true }
  | .release =>
      if !s.pressed || s.disabled || !s.email.valid || !s.shipping.valid || s.placed.isSome
      then { s with pressed := false }
      else { s with pressed := false,
                    placed := some (s.serverEmail == s.email.shown
                      && s.serverShipping == s.shipping.shown) }

-- Typing is impossible while the button is held, and a human release comes at
-- least one render after the last change.
def allowed (s : S) : Event -> Bool
  | .type _ _ _ => !s.pressed
  | .release => !s.dirty
  | _ => true

inductive Reachable : S -> Prop where
  | init : Reachable {}
  | step (s : S) (e : Event) : Reachable s -> allowed s e = true -> Reachable (step s e)

-- When placeOrder is sent, the cart holds the values the shopper sees.
def WhatYouSee (s : S) : Prop := s.placed ≠ some false

def applyReq (acc : Nat × Nat) : Field × Nat -> Nat × Nat
  | (.email, v) => (v, acc.2)
  | (.shipping, v) => (acc.1, v)

-- The server values once every queued save has been applied.
def S.eventual (s : S) : Nat × Nat := s.queue.foldl applyReq (s.serverEmail, s.serverShipping)

def Inv (s : S) : Prop :=
  (s.dirty = false -> s.disabled = s.shouldDisable)
    /\ (s.email.valid = true -> s.email.pending = none \/ s.email.pending = some s.email.shown)
    /\ (s.shipping.valid = true ->
      s.shipping.pending = none \/ s.shipping.pending = some s.shipping.shown)
    /\ (s.email.valid = true -> s.email.pending = none -> s.eventual.1 = s.email.shown)
    /\ (s.shipping.valid = true -> s.shipping.pending = none -> s.eventual.2 = s.shipping.shown)
    /\ (s.pressed = true -> s.email.pending = none)
    /\ s.placed ≠ some false

theorem inv_init : Inv {} := by
  simp [Inv, S.eventual, S.shouldDisable, S.locked]

theorem inv_step (s : S) (e : Event) (h : Inv s) (ha : allowed s e = true) :
    Inv (step s e) := by
  obtain ⟨h1, h2, h3, h4, h5, h6, h7⟩ := h
  cases e with
  | type f v ok =>
    cases f <;> cases ok <;>
      simp_all [step, allowed, Inv, S.setInput, S.input, typeInput, S.eventual]
  | fire f =>
    cases f
    · simp only [step, flush, flushEmail]
      cases hp : s.email.pending with
      | none => simp_all [Inv, S.eventual]
      | some v =>
        cases hv : s.email.valid
        · simp_all [Inv, S.eventual]
        · have : v = s.email.shown := by simp_all
          subst this
          simp_all [Inv, S.eventual, applyReq]
    · simp only [step, flush, flushShipping]
      cases hp : s.shipping.pending with
      | none => simp_all [Inv, S.eventual]
      | some v =>
        cases hv : s.shipping.valid
        · simp_all [Inv, S.eventual, applyReq]
        · have : v = s.shipping.shown := by simp_all
          subst this
          simp_all [Inv, S.eventual, applyReq]
  | process =>
    cases hq : s.queue with
    | nil => simp_all [step, Inv, S.eventual]
    | cons r rest =>
      obtain ⟨f, v⟩ := r
      cases f <;> simp_all [step, Inv, S.save, S.eventual, applyReq]
  | render => simp_all [step, Inv, S.eventual, S.shouldDisable, S.locked]
  | press =>
    simp only [step, flushEmail]
    cases hp : s.email.pending with
    | none => simp_all [Inv, S.eventual]
    | some v =>
      cases hv : s.email.valid
      · simp_all [Inv, S.eventual]
      · have : v = s.email.shown := by simp_all
        subst this
        simp_all [Inv, S.eventual, applyReq]
  | release =>
    simp only [allowed, Bool.not_eq_true'] at ha
    have hdis := h1 ha
    simp only [S.shouldDisable, S.locked] at hdis
    cases hpr : s.pressed <;> cases hd : s.disabled <;> cases hev : s.email.valid <;>
      cases hsv : s.shipping.valid <;> cases hpl : s.placed <;> cases hq : s.queue <;>
      cases hsp : s.shipping.pending <;>
      simp_all [step, Inv, S.eventual, S.shouldDisable, S.locked]

theorem placed_matches (s : S) (h : Reachable s) : WhatYouSee s := by
  have : Inv s := by
    induction h with
    | init => exact inv_init
    | step s e _ ha ih => exact inv_step s e ih ha
  exact this.2.2.2.2.2.2

def run (es : List Event) : S := es.foldl step {}

-- Whether every event in the trace satisfies `allowed`.
def valid (es : List Event) : Bool :=
  (es.foldl (fun (acc : Bool × S) e => (acc.1 && allowed acc.2 e, step acc.2 e))
    (true, {})).1

/-! ## Without the timing assumption

The shopper types an email and taps Place Order before the button re-renders.
Leaving the field queues the email save, but the button still shows enabled, so
`placeOrder` goes out while the cart has the old email.
-/

def tap : List Event := [.type .email 1 true, .render, .press, .release]

example : valid tap = false := by decide
example : (run tap).placed = some false := by decide

/-! ## With the timing assumption

The same shopper with a render before the release: the queued save disables the
button, the release is ignored, and the next press places the order with the new email.
-/

def slowTap : List Event :=
  [.type .email 1 true, .render, .press, .render, .release,
   .process, .render, .press, .render, .release]

example : valid slowTap = true := by decide
example : (run slowTap).placed = some true := by decide

end Checkout.PlaceOrderGate
