import Payment.Proofs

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
