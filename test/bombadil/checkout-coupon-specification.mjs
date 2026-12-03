import { always, eventually } from '@antithesishq/bombadil';
import { actions } from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { checkoutState } from './checkout-state.mjs';
import { pause } from './checkout-actions.mjs';
import { advanceCoupon, couponReport } from './checkout-coupon-actions.mjs';

export {
  noConsoleErrors, noUncaughtExceptions, noUnhandledPromiseRejections,
  cartCacheIsConsistent, cartBadgeEventuallyAgrees, checkoutBecomesUsable,
} from './checkout-specification.mjs';
export { campaignNeverPlacesOrders } from './checkout-fuzz-specification.mjs';

export const couponSetup = checkoutExploration.when(() => !checkoutState.current.prepared);
export const couponExploration = actions(() => (checkoutState.current.prepared
  && !couponReport.current.pending && !couponReport.current.error
  && couponReport.current.stage !== 'complete' ? [advanceCoupon()] : [pause()]));

export const couponCheckoutMatchesCommerce = always(() => (
  !couponReport.current.error
  && Object.values(couponReport.current.checks).every((check) => check.differences.length === 0)
));
export const couponScenarioCompletes = eventually(() => couponReport.current.stage === 'complete')
  .within(120, 'seconds');
