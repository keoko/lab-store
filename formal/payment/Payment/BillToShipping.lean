set_option autoImplicit false

/-!
"Bill to shipping address" in the checkout drop-in, with addresses abstracted to
numbers. Checking the box sets component state and immediately requests
`setBillingAddressOnCart(same_as_shipping: true)`; a failure unchecks it. The
published `isBillToShipping` checkout value is updated by an effect after render
(`publish`). A shipping save reads the published value: when true it sends shipping
and `same_as_shipping` billing in one request, otherwise shipping only. Requests
run in order through one queue. The server's `same_as_shipping` copies the
shipping address at processing time.
-/

namespace Checkout.BillToShipping

inductive Req where
  | shipOnly (address : Nat)
  | shipAndBill (address : Nat)
  | billSame
  deriving DecidableEq, Repr

structure Server where
  shipping : Nat := 0
  billing : Nat := 0
  deriving DecidableEq, Repr

structure S where
  checked : Bool := true
  published : Bool := true
  queue : List Req := []
  server : Server := {}
  deriving DecidableEq, Repr

inductive Event where
  | toggle (checked : Bool)
  | publish
  | saveShipping (address : Nat)
  | process
  -- The billing sync request fails; the drop-in unchecks the box.
  | billSameFails
  -- Only the shipping half of a combined request is applied.
  | partialFailure
  deriving DecidableEq, Repr

def apply (srv : Server) : Req -> Server
  | .shipOnly a => { srv with shipping := a }
  | .shipAndBill a => { shipping := a, billing := a }
  | .billSame => { srv with billing := srv.shipping }

def applyAll (q : List Req) (srv : Server) : Server := q.foldl apply srv

-- `atomic` publishes the checkbox value in the same step that changes it.
def step (atomic : Bool) (s : S) : Event -> S
  | .toggle b =>
      let s := { s with checked := b, published := if atomic then b else s.published }
      if b then { s with queue := s.queue ++ [.billSame] } else s
  | .publish => { s with published := s.checked }
  | .saveShipping a =>
      { s with queue := s.queue ++ [if s.published then .shipAndBill a else .shipOnly a] }
  | .process =>
      match s.queue with
      | [] => s
      | r :: rest => { s with queue := rest, server := apply s.server r }
  | .billSameFails =>
      match s.queue with
      | .billSame :: rest =>
          { s with queue := rest, checked := false,
                   published := if atomic then false else s.published }
      | _ => s
  | .partialFailure =>
      match s.queue with
      | .shipAndBill a :: rest => { s with queue := rest, server := apply s.server (.shipOnly a) }
      | _ => s

def run (atomic : Bool) (events : List Event) : S := events.foldl (step atomic) {}

-- The Bombadil property `billingFollowsShipping`, at quiescence.
def Follows (s : S) : Prop :=
  s.checked = true -> s.published = true -> s.queue = [] -> s.server.billing = s.server.shipping

def Event.isPartial : Event -> Bool
  | .partialFailure => true
  | _ => false

-- Once every queued request has run, billing will equal shipping while checked.
def Inv (s : S) : Prop :=
  s.published = s.checked
    /\ (s.checked = true ->
      (applyAll s.queue s.server).billing = (applyAll s.queue s.server).shipping)

theorem applyAll_append (q : List Req) (r : Req) (srv : Server) :
    applyAll (q ++ [r]) srv = apply (applyAll q srv) r := by
  simp [applyAll, List.foldl_append]

theorem step_inv (s : S) (e : Event) (h : Inv s) (hp : e.isPartial = false) :
    Inv (step true s e) := by
  obtain ⟨checked, published, queue, server⟩ := s
  obtain ⟨h1, h2⟩ := h
  simp only at h1 h2
  subst h1
  cases e with
  | toggle b => cases b <;> simp [step, Inv, applyAll_append, apply]
  | publish => exact ⟨rfl, h2⟩
  | saveShipping a =>
    cases published <;> simp [step, Inv, applyAll_append, apply] at h2 ⊢
  | process =>
    cases queue with
    | nil => exact ⟨rfl, h2⟩
    | cons r rest => exact ⟨rfl, h2⟩
  | billSameFails =>
    cases queue with
    | nil => exact ⟨rfl, h2⟩
    | cons r rest => cases r <;> simp [step, Inv] <;> first | exact h2 | trivial
  | partialFailure => simp [Event.isPartial] at hp

theorem atomic_publish_billing_follows_shipping (events : List Event)
    (hp : forall e, e ∈ events -> e.isPartial = false) : Follows (run true events) := by
  have inv : Inv (run true events) := by
    suffices forall s, Inv s -> Inv (events.foldl (step true) s) from
      this {} (by simp [Inv, applyAll])
    induction events with
    | nil => intro s h; exact h
    | cons e rest ih =>
      intro s h
      exact ih (fun x hx => hp x (by simp [hx])) _ (step_inv s e h (hp e (by simp)))
  intro hc _ hq
  have := inv.2 hc
  simp [hq, applyAll] at this
  exact this

-- The drop-in publishes after render: a shipping save in that window is sent as
-- shipping-only after the billing copy, leaving the old billing address.
private def effectLag : List Event :=
  [.toggle false, .publish, .toggle true, .saveShipping 1, .publish, .process, .process]

example : (run false effectLag).checked = true := by decide
example : (run false effectLag).queue = [] := by decide
example : (run false effectLag).server.billing ≠ (run false effectLag).server.shipping := by
  decide

-- The same interleaving cannot occur with atomic publication.
example : (run true effectLag).server.billing = (run true effectLag).server.shipping := by
  decide

-- A combined request whose billing half fails leaves the box checked but out of sync.
example :
    let s := run true [.saveShipping 1, .partialFailure]
    s.checked = true /\ s.queue = [] /\ s.server.billing ≠ s.server.shipping := by
  decide

/-!
## Shipping saves through the form

The browser probe showed the drop-in protects shoppers differently from the
model above. Shipping saves come from the form: an input starts a one-second
debounce (`edit`), after which the save is queued (`fire`), reading the published
checkbox value. The checkbox is disabled from the first input until the save
completes (`lock`). The `fire` step is still allowed to happen before `publish`.

One timing assumption remains: a shopper cannot start typing within one render
of clicking the checkbox (`Allowed`).
-/

namespace Form

structure F where
  checked : Bool := true
  published : Bool := true
  editing : Option Nat := none
  queue : List Req := []
  server : Server := {}
  deriving DecidableEq, Repr

inductive Ev where
  | toggle (checked : Bool)
  | publish
  | edit (address : Nat)
  | fire
  | process
  | billSameFails
  deriving DecidableEq, Repr

def step (lock : Bool) (s : F) : Ev -> F
  | .toggle b =>
      if lock && s.editing.isSome then s
      else
        let s := { s with checked := b }
        if b then { s with queue := s.queue ++ [.billSame] } else s
  | .publish => { s with published := s.checked }
  | .edit a => { s with editing := some a }
  | .fire =>
      match s.editing with
      | none => s
      | some a =>
          { s with editing := none,
                   queue := s.queue ++ [if s.published then .shipAndBill a else .shipOnly a] }
  | .process =>
      match s.queue with
      | [] => s
      | r :: rest => { s with queue := rest, server := apply s.server r }
  | .billSameFails =>
      match s.queue with
      | .billSame :: rest => { s with queue := rest, checked := false }
      | _ => s

def allowed (s : F) : Ev -> Bool
  | .edit _ => s.published == s.checked
  | _ => true

inductive Reachable (lock : Bool) : F -> Prop where
  | init : Reachable lock {}
  | step (s : F) (e : Ev) : Reachable lock s -> allowed s e = true -> Reachable lock (step lock s e)

def Follows (s : F) : Prop :=
  s.checked = true -> s.published = true -> s.queue = [] -> s.server.billing = s.server.shipping

def Inv (s : F) : Prop :=
  (s.checked = true ->
      (applyAll s.queue s.server).billing = (applyAll s.queue s.server).shipping)
    /\ (s.editing.isSome = true -> s.checked = true -> s.published = true)

theorem step_inv (s : F) (e : Ev) (h : Inv s) (ha : allowed s e = true) :
    Inv (step true s e) := by
  obtain ⟨checked, published, editing, queue, server⟩ := s
  obtain ⟨h1, h2⟩ := h
  simp only at h1 h2
  cases e with
  | toggle b =>
    cases editing <;> cases b <;> simp_all [step, Inv, applyAll_append, apply]
  | publish => simp_all [step, Inv]
  | edit a =>
    simp only [allowed, beq_iff_eq] at ha
    subst ha
    simp_all [step, Inv]
  | fire =>
    cases editing with
    | none => simp_all [step, Inv]
    | some a =>
      cases checked <;> cases published <;> simp_all [step, Inv, applyAll_append, apply]
  | process =>
    cases queue with
    | nil => simp_all [step, Inv]
    | cons r rest => exact ⟨h1, h2⟩
  | billSameFails =>
    cases queue with
    | nil => simp_all [step, Inv]
    | cons r rest => cases r <;> simp_all [step, Inv]

theorem form_saves_billing_follows_shipping (s : F) (h : Reachable true s) : Follows s := by
  have inv : Inv s := by
    induction h with
    | init => simp [Inv, applyAll]
    | step s e _ ha ih => exact step_inv s e ih ha
  intro hc _ hq
  have := inv.1 hc
  simp [hq, applyAll] at this
  exact this

def run (lock : Bool) (events : List Ev) : F := events.foldl (step lock) {}

def valid (events : List Ev) : Bool :=
  (events.foldl (fun (acc : F × Bool) e => (step false acc.1 e, acc.2 && allowed acc.1 e))
    ({}, true)).2

-- Without the lock, the shopper ticks the box while a typed edit is pending.
private def unlocked : List Ev :=
  [.toggle false, .publish, .edit 1, .toggle true, .fire, .publish, .process, .process]

example : valid unlocked = true := by decide
example :
    let s := run false unlocked
    s.checked = true /\ s.published = true /\ s.queue = [] /\ s.server.billing ≠ s.server.shipping := by
  decide
example : (run true unlocked).checked = false := by decide

-- With the lock but without the timing assumption: typing starts within one render
-- of the tick.
private def fastTyping : List Ev :=
  [.toggle false, .publish, .toggle true, .edit 1, .fire, .publish, .process, .process]

example : valid fastTyping = false := by decide
example :
    let s := run true fastTyping
    s.checked = true /\ s.published = true /\ s.queue = [] /\ s.server.billing ≠ s.server.shipping := by
  decide

end Form

end Checkout.BillToShipping
