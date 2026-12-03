import Payment.Model
import Payment.Cart

set_option autoImplicit false

/-!
Composition of the client policy with the server cart model. The client may retry
`placeOrder` for the same cart after an unknown order outcome, using the server's
per-cart mutex as reconciliation: a retry either places the order, is rejected
because a placement is in flight (still unknown), or returns `CART_NOT_ACTIVE`
(an order exists). Order no-effect evidence is not needed and is not accepted.
Client responses are constrained by server state, and server steps only process
issued request IDs. Server crashes are excluded (see `Payment.Cart`).
-/

namespace Payment.Composed

structure Sys where
  client : State := {}
  server : Cart.Cart := {}

inductive Event where
  | client (event : Payment.Event)
  | server (event : Cart.Event)
  deriving DecidableEq, Repr

-- Retry policy: an unknown order outcome permits another order request for the same
-- cart and payment preparation. Order no-effect events are disabled below.
def clientStep (s : State) (event : Payment.Event) : State :=
  match s.phase, event with
  | .orderUnknown, .placeOrder =>
      { s with phase := .ordering, orderRequests := s.orderRequests + 1 }
  | _, _ => step s event

def clientEnabled (sys : Sys) : Payment.Event -> Bool
  | .orderOK r | .reconcileOrderOK r => sys.server.orderedBy = some r
  | .orderCartInactive _ => sys.server.active = false
  | .orderNoEffect _ | .reconcileOrderNoEffect _ => false
  | _ => true

def serverEnabled (sys : Sys) (event : Cart.Event) : Bool :=
  !event.isCrash && 1 <= event.request && event.request <= sys.client.orderRequests

def sysStep (sys : Sys) : Event -> Sys
  | .client e => if clientEnabled sys e then { sys with client := clientStep sys.client e } else sys
  | .server e =>
      if serverEnabled sys e then { sys with server := Cart.step sys.server e } else sys

def run (events : List Event) : Sys := events.foldl sysStep {}

def ClientInv (s : State) : Prop :=
  s.orderNoEffects = 0 /\
  match s.phase with
  | .ready =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids
        /\ s.orderRequests = 0 /\ s.paymentConfirmed = false
  | .paying | .paymentUnknown =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ s.orderRequests = 0 /\ s.paymentConfirmed = false
  | .prepared | .revalidating =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ s.orderRequests = 0 /\ s.paymentConfirmed = true
  | .ordering | .orderUnknown | .confirmed =>
      s.paymentRequests = s.paymentNoEffects + s.paymentVoids + 1
        /\ 1 <= s.orderRequests /\ s.paymentConfirmed = true

def Inv (sys : Sys) : Prop :=
  Cart.Inv sys.server /\ ClientInv sys.client
    /\ (sys.server.orders = 1 -> 1 <= sys.client.orderRequests)
    /\ (sys.client.phase = .confirmed -> sys.server.orders = 1)

theorem clientStep_inv (s : State) (e : Payment.Event) (h : ClientInv s)
    (hn : forall r, e ≠ .orderNoEffect r /\ e ≠ .reconcileOrderNoEffect r) :
    ClientInv (clientStep s e) := by
  obtain ⟨phase, pr, pn, pv, orr, on, pc⟩ := s
  cases phase <;> cases e
  all_goals first
    | (exfalso; exact (hn _).1 rfl)
    | (exfalso; exact (hn _).2 rfl)
    | (clear hn; simp only [clientStep, step]
       first | (split <;> simp_all [ClientInv] <;> omega) | simp_all [ClientInv])

theorem orderRequests_mono (s : State) (e : Payment.Event) :
    s.orderRequests <= (clientStep s e).orderRequests := by
  obtain ⟨phase, pr, pn, pv, orr, on, pc⟩ := s
  cases phase <;> cases e <;> simp only [clientStep, step] <;> (try split) <;> simp

def confirms : Payment.Event -> Bool
  | .orderOK _ | .reconcileOrderOK _ | .orderCartInactive _ => true
  | _ => false

theorem clientStep_confirmed (s : State) (e : Payment.Event)
    (h : (clientStep s e).phase = .confirmed) : s.phase = .confirmed \/ confirms e = true := by
  obtain ⟨phase, pr, pn, pv, orr, on, pc⟩ := s
  cases phase <;> cases e <;> simp only [clientStep, step, confirms] at h ⊢ <;>
    (try split at h) <;> simp_all

theorem sysStep_inv (sys : Sys) (e : Event) (h : Inv sys) : Inv (sysStep sys e) := by
  obtain ⟨hs, hc, ho, hconf⟩ := h
  cases e with
  | client e =>
    simp only [sysStep]
    split
    · next he =>
      have hn : forall r, e ≠ .orderNoEffect r /\ e ≠ .reconcileOrderNoEffect r := by
        intro r; constructor <;> intro hx <;> simp [hx, clientEnabled] at he
      refine ⟨hs, clientStep_inv _ _ hc hn, ?_, ?_⟩
      · intro h1; exact Nat.le_trans (ho h1) (orderRequests_mono _ _)
      · intro hp
        dsimp only at hp ⊢
        rcases clientStep_confirmed _ _ hp with hp | hp
        · exact hconf hp
        · obtain ⟨c1, -, -, c4, c5⟩ := hs
          cases e <;> simp only [confirms, clientEnabled, decide_eq_true_eq, Bool.false_eq_true] at hp he
          all_goals
            first
              | exact c4 he
              | (have : sys.server.orderedBy ≠ none := by simp [he]
                 have := mt c5.2 this; omega)
    · exact ⟨hs, hc, ho, hconf⟩
  | server e =>
    simp only [sysStep]
    split
    · next he =>
      simp only [serverEnabled, Bool.and_eq_true, Bool.not_eq_true',
        decide_eq_true_eq] at he
      obtain ⟨⟨hcrash, hlo⟩, hhi⟩ := he
      have hs' := Cart.step_inv _ _ hs hcrash
      refine ⟨hs', hc, ?_, ?_⟩
      · intro h1; dsimp only at h1 ⊢; omega
      · intro hp
        dsimp only at hp ⊢
        have := hconf hp
        have := Cart.orders_mono sys.server e
        have := hs'.1
        omega
    · exact ⟨hs, hc, ho, hconf⟩

theorem all_traces_inv (events : List Event) : Inv (run events) := by
  have init : Inv ({} : Sys) := by
    simp [Inv, Cart.Inv, ClientInv]
  suffices forall s, Inv s -> Inv (events.foldl sysStep s) from this _ init
  induction events with
  | nil => intro s h; exact h
  | cons e rest ih => intro s h; exact ih _ (sysStep_inv s e h)

theorem retries_place_at_most_one_order (events : List Event) :
    (run events).server.orders <= 1 :=
  (all_traces_inv events).1.1

theorem confirmed_implies_order (events : List Event)
    (h : (run events).client.phase = .confirmed) : (run events).server.orders = 1 :=
  (all_traces_inv events).2.2.2 h

-- Once an order exists, the checkout is past payment preparation with exactly one
-- unreleased preparation, and cannot prepare payment again.
theorem order_exists_blocks_new_payment (events : List Event)
    (h : (run events).server.orders = 1) :
    let c := (run events).client
    c.paymentRequests = c.paymentNoEffects + c.paymentVoids + 1
      /\ c.paymentConfirmed = true /\ clientStep c .submit = c := by
  obtain ⟨_, hc, ho, _⟩ := all_traces_inv events
  have h1 := ho h
  generalize (run events).client = c at *
  obtain ⟨phase, pr, pn, pv, orr, on, pc⟩ := c
  obtain ⟨_, hc⟩ := hc
  cases phase <;> simp_all [clientStep, step] <;> omega

theorem cart_inactive_resolves_unknown (sys : Sys)
    (h : sys.client.phase = .orderUnknown) (hi : sys.server.active = false) :
    (sysStep sys (.client (.orderCartInactive sys.client.orderRequests))).client.phase
      = .confirmed := by
  simp [sysStep, clientEnabled, hi, clientStep, step, h]

-- Timeout while the first placement holds the mutex; the retry is rejected, then after
-- the first request deactivates the cart, a further retry learns CART_NOT_ACTIVE.
private def retryTrace : List Event := [
  .client .submit, .client (.paymentOK 1), .client .placeOrder,
  .server (.acquire 1), .server (.place 1), .client (.orderTimeout 1),
  .client .placeOrder, .server (.acquire 2), .client (.orderTimeout 2),
  .server (.deactivate 1), .server (.release 1),
  .client .placeOrder, .server (.acquire 3), .server (.place 3),
  .client (.orderCartInactive 3)]

#guard (run retryTrace).server.orders == 1
#guard (run retryTrace).client.phase == .confirmed
#guard (run retryTrace).client.paymentRequests == 1
#guard (run retryTrace).client.orderRequests == 3

end Payment.Composed
