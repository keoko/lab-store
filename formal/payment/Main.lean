import Lean
import Payment.Model

open Lean Payment

private def phaseName : Phase -> String
  | .ready => "ready"
  | .paying => "paying"
  | .paymentUnknown => "payment-unknown"
  | .prepared => "prepared"
  | .revalidating => "revalidating"
  | .ordering => "ordering"
  | .orderUnknown => "order-unknown"
  | .confirmed => "confirmed"

private def snapshot (s : State) : Json :=
  Json.mkObj [
    ("phase", toJson (phaseName s.phase)),
    ("paymentRequests", toJson s.paymentRequests),
    ("paymentNoEffects", toJson s.paymentNoEffects),
    ("paymentVoids", toJson s.paymentVoids),
    ("orderRequests", toJson s.orderRequests),
    ("orderNoEffects", toJson s.orderNoEffects),
    ("paymentConfirmed", toJson s.paymentConfirmed)
  ]

private def parseEvent (text : String) : Except String Event := do
  match text.splitOn ":" with
  | ["submit"] => return .submit
  | ["place-order"] => return .placeOrder
  | [kind, token] =>
    let some request := token.toNat? | throw s!"Invalid request ID: {token}"
    match kind with
    | "payment-ok" => return .paymentOK request
    | "payment-no-effect" => return .paymentNoEffect request
    | "payment-timeout" => return .paymentTimeout request
    | "reconcile-payment-ok" => return .reconcilePaymentOK request
    | "reconcile-payment-no-effect" => return .reconcilePaymentNoEffect request
    | "payment-valid" => return .paymentValid request
    | "payment-voided" => return .paymentVoided request
    | "order-ok" => return .orderOK request
    | "order-no-effect" => return .orderNoEffect request
    | "order-timeout" => return .orderTimeout request
    | "reconcile-order-ok" => return .reconcileOrderOK request
    | "reconcile-order-no-effect" => return .reconcileOrderNoEffect request
    | "order-cart-inactive" => return .orderCartInactive request
    | _ => throw s!"Unknown event: {text}"
  | _ => throw s!"Unknown event: {text}"

private def evaluate (input : String) : Except String Json := do
  let json <- Json.parse input
  let names : List String <- fromJson? json
  let events <- names.mapM parseEvent
  let (_, states) := events.foldl (fun (s, states) event =>
    let next := step s event
    (next, states ++ [snapshot next])) (initial, [snapshot initial])
  return toJson states

def main : IO UInt32 := do
  let input <- (<- IO.getStdin).readToEnd
  match evaluate input with
  | .ok result =>
    (<- IO.getStdout).putStrLn result.compress
    return 0
  | .error message =>
    (<- IO.getStderr).putStrLn message
    return 1
