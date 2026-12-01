import Payment.Proofs
import Payment.Cart
import Payment.Composed
import Payment.Settlement
import Payment.BillToShipping

#print axioms Payment.all_traces_safe
#print axioms Payment.at_most_one_unaccounted_payment
#print axioms Payment.at_most_one_unaccounted_order
#print axioms Payment.order_requires_payment_confirmation
#print axioms Payment.submit_is_idempotent
#print axioms Payment.place_order_is_idempotent
#print axioms Payment.ambiguous_payment_blocks_retry
#print axioms Payment.ambiguous_order_blocks_retry
#print axioms Payment.stale_payment_success_ignored
#print axioms Payment.stale_order_success_ignored
#print axioms Payment.confirmed_is_terminal
#print axioms Payment.order_retry_requires_payment_lookup
#print axioms Payment.order_no_effect_does_not_reuse_payment
#print axioms Payment.cart_inactive_is_not_no_effect
#print axioms Payment.cart_inactive_never_permits_retry
#print axioms Payment.Cart.at_most_one_order_per_cart
#print axioms Payment.Cart.cart_not_active_implies_order
#print axioms Payment.Composed.retries_place_at_most_one_order
#print axioms Payment.Composed.confirmed_implies_order
#print axioms Payment.Composed.order_exists_blocks_new_payment
#print axioms Payment.Composed.cart_inactive_resolves_unknown
#print axioms Payment.Settlement.at_most_one_order
#print axioms Payment.Settlement.authorize_mode_never_captures
#print axioms Payment.Settlement.authorize_mode_hold_is_voidable
#print axioms Payment.Settlement.stranded_capture_is_permanent
#print axioms Checkout.BillToShipping.atomic_publish_billing_follows_shipping
