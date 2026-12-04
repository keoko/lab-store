import { always, eventually } from '@antithesishq/bombadil';
import { actions, weighted } from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { signOutExploration } from './checkout-signout-specification.mjs';
import { checkoutState } from './checkout-state.mjs';
import { pause } from './checkout-actions.mjs';
import { advanceSignIn, signInReport } from './checkout-signin-actions.mjs';

export {
  noUncaughtExceptions, noUnhandledPromiseRejections, cartCacheIsConsistent,
  cartBadgeEventuallyAgrees,
} from './checkout-specification.mjs';
export { campaignNeverPlacesOrders } from './checkout-fuzz-specification.mjs';

export const signInSetup = weighted([
  [1, signOutExploration.when(() => !signInReport.current.guestCheckout)],
  [1, checkoutExploration.when(() => signInReport.current.guestCheckout
    && !checkoutState.current.prepared)],
]);
export const signInExploration = actions(() => (checkoutState.current.prepared
  && !signInReport.current.pending && !signInReport.current.error
  && (signInReport.current.stage !== 'verify' || checkoutState.current.signedIn)
  && signInReport.current.stage !== 'complete' ? [advanceSignIn()] : [pause()]));

export const cancelledSignInPreservesCheckout = always(() => (
  !signInReport.current.checks.cancel || signInReport.current.checks.cancel.differences.length === 0
));
export const rejectedSignInPreservesCheckout = always(() => (
  !signInReport.current.checks.rejected
    || signInReport.current.checks.rejected.differences.length === 0
));
export const signedInCheckoutMatchesCustomerCart = always(() => (
  !signInReport.current.checks.success
    || signInReport.current.checks.success.differences.length === 0
));
export const signInScenarioCompletes = eventually(() => signInReport.current.stage === 'complete')
  .within(120, 'seconds');
