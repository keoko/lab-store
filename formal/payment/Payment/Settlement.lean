set_option autoImplicit false

/-!
Payment effects of server-side `placeOrder` attempts for one cart and one PayPal
order. Within the per-cart mutex an attempt pays (authorize, or authorize and
capture, by `Mode`), then creates the order and deactivates the cart. An attempt
may fail and release the mutex at any point, e.g. order creation failing after
payment. PayPal answers a repeated operation with ORDER_ALREADY_AUTHORIZED /
ORDER_ALREADY_CAPTURED instead of a second effect; `acceptsExisting` says whether
Payment Services then proceeds with order creation, which is not documented.
Adobe auto-voids an authorization without an order only in Authorize mode.
-/

namespace Payment.Settlement

inductive Mode where
  | authorize
  | authorizeAndCapture
  deriving DecidableEq, Repr

structure Config where
  mode : Mode
  acceptsExisting : Bool

inductive Funds where
  | none
  | authorized
  | captured
  | voided
  deriving DecidableEq, Repr

structure S where
  holder : Option Nat := none
  paid : Bool := false
  active : Bool := true
  orders : Nat := 0
  funds : Funds := .none
  deriving DecidableEq, Repr

inductive Event where
  | acquire (request : Nat)
  | pay (request : Nat)
  | createOrder (request : Nat)
  | release (request : Nat)
  | autoVoid
  deriving DecidableEq, Repr

def effect : Mode -> Funds
  | .authorize => .authorized
  | .authorizeAndCapture => .captured

def step (cfg : Config) (s : S) : Event -> S
  | .acquire r => if s.holder = none then { s with holder := some r, paid := false } else s
  | .pay r =>
      if s.holder = some r /\ s.active = true /\ s.paid = false then
        match s.funds with
        | .none => { s with funds := effect cfg.mode, paid := true }
        | .authorized | .captured => if cfg.acceptsExisting then { s with paid := true } else s
        | .voided => s
      else s
  | .createOrder r =>
      if s.holder = some r /\ s.paid = true /\ s.active = true then
        { s with orders := s.orders + 1, active := false }
      else s
  | .release r => if s.holder = some r then { s with holder := none, paid := false } else s
  | .autoVoid =>
      if cfg.mode = .authorize /\ s.funds = .authorized /\ s.orders = 0 /\ s.holder = none then
        { s with funds := .voided }
      else s

def run (cfg : Config) (events : List Event) : S := events.foldl (step cfg) {}

-- Funds taken with no order and no attempt in progress.
def Stranded (s : S) : Prop := s.funds = .captured /\ s.orders = 0 /\ s.holder = none

def Inv (s : S) : Prop := s.orders <= 1 /\ (s.active = false <-> s.orders = 1)

theorem step_inv (cfg : Config) (s : S) (e : Event) (h : Inv s) : Inv (step cfg s e) := by
  obtain ⟨holder, paid, active, orders, funds⟩ := s
  obtain ⟨h1, h2⟩ := h
  cases e <;> simp only [step]
  all_goals
    split
    all_goals
      first
        | (cases funds <;> simp only [] <;> (try split) <;> exact ⟨h1, h2⟩)
        | (cases active <;> simp_all [Inv] <;> omega)
        | exact ⟨h1, h2⟩

theorem fold_inv (cfg : Config) (events : List Event) (s : S) (h : Inv s) :
    Inv (events.foldl (step cfg) s) := by
  induction events generalizing s with
  | nil => exact h
  | cons e rest ih => exact ih _ (step_inv cfg s e h)

theorem at_most_one_order (cfg : Config) (events : List Event) :
    (run cfg events).orders <= 1 :=
  (fold_inv cfg events {} (by simp [Inv])).1

theorem authorize_mode_never_captures (cfg : Config) (hm : cfg.mode = .authorize)
    (events : List Event) : (run cfg events).funds ≠ .captured := by
  suffices forall s : S, s.funds ≠ .captured -> (events.foldl (step cfg) s).funds ≠ .captured
    from this {} (by simp)
  induction events with
  | nil => intro s h; exact h
  | cons e rest ih =>
    intro s h
    apply ih
    obtain ⟨holder, paid, active, orders, funds⟩ := s
    cases e <;> simp only [step] <;> (try split) <;> simp_all [effect]
    all_goals (cases funds <;> simp_all <;> (try split) <;> simp_all)

-- An authorization left without an order can always be voided once no attempt runs.
theorem authorize_mode_hold_is_voidable (cfg : Config) (hm : cfg.mode = .authorize) (s : S)
    (hf : s.funds = .authorized) (ho : s.orders = 0) (hh : s.holder = none) :
    (step cfg s .autoVoid).funds = .voided := by
  simp [step, hm, hf, ho, hh]

theorem idle_unpaid_step (cfg : Config) (s : S) (e : Event)
    (h : s.holder = none -> s.paid = false) :
    (step cfg s e).holder = none -> (step cfg s e).paid = false := by
  obtain ⟨holder, paid, active, orders, funds⟩ := s
  cases e <;> simp only [step] <;> split <;> simp_all
  all_goals (cases funds <;> simp_all <;> (try split) <;> simp_all)

theorem idle_unpaid (cfg : Config) (events : List Event) :
    (run cfg events).holder = none -> (run cfg events).paid = false := by
  suffices forall s : S, (s.holder = none -> s.paid = false) ->
      (events.foldl (step cfg) s).holder = none -> (events.foldl (step cfg) s).paid = false
    from this {} (by simp)
  induction events with
  | nil => intro s h; exact h
  | cons e rest ih => intro s h; exact ih _ (idle_unpaid_step cfg s e h)

def Captured (s : S) : Prop := s.funds = .captured /\ s.orders = 0 /\ s.paid = false

theorem captured_step (cfg : Config) (hm : cfg.mode = .authorizeAndCapture)
    (ha : cfg.acceptsExisting = false) (s : S) (e : Event) (h : Captured s) :
    Captured (step cfg s e) := by
  obtain ⟨holder, paid, active, orders, funds⟩ := s
  obtain ⟨hf, ho, hp⟩ := h
  simp only at hf ho hp
  subst hf ho hp
  cases e <;> simp only [step] <;> split <;> simp_all [Captured]

-- If Payment Services rejects PayPal's already-captured answer, a stranded capture is
-- permanent: no sequence of retries creates the order or releases the funds.
theorem stranded_capture_is_permanent (cfg : Config) (hm : cfg.mode = .authorizeAndCapture)
    (ha : cfg.acceptsExisting = false) (before after : List Event)
    (hs : Stranded (run cfg before)) :
    (run cfg (before ++ after)).funds = .captured
      /\ (run cfg (before ++ after)).orders = 0 := by
  obtain ⟨hf, ho, hh⟩ := hs
  have hp := idle_unpaid cfg before hh
  suffices forall s : S, Captured s -> Captured (after.foldl (step cfg) s) by
    have := this _ ⟨hf, ho, hp⟩
    simp only [run, List.foldl_append]
    exact ⟨this.1, this.2.1⟩
  induction after with
  | nil => intro s h; exact h
  | cons e rest ih => intro s h; exact ih _ (captured_step cfg hm ha s e h)

private def captureRejecting : Config := { mode := .authorizeAndCapture, acceptsExisting := false }
private def captureAccepting : Config := { mode := .authorizeAndCapture, acceptsExisting := true }
private def authorizing : Config := { mode := .authorize, acceptsExisting := false }

-- Order creation fails after capture; the attempt releases the mutex.
private def failedAfterPayment : List Event := [.acquire 1, .pay 1, .release 1]

example : Stranded (run captureRejecting failedAfterPayment) := by unfold Stranded; decide
example : (run captureRejecting (failedAfterPayment ++
    [.acquire 2, .pay 2, .createOrder 2, .release 2])).orders = 0 := by decide
example : (run captureAccepting (failedAfterPayment ++
    [.acquire 2, .pay 2, .createOrder 2, .release 2])).orders = 1 := by decide
example : (run authorizing (failedAfterPayment ++ [.autoVoid])).funds = .voided := by decide

end Payment.Settlement
