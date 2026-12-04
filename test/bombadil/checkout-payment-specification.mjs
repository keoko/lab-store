import { always, eventually } from '@antithesishq/bombadil';
import { actions } from '@antithesishq/bombadil/browser';
import { checkoutExploration } from './checkout-specification.mjs';
import { checkoutState } from './checkout-state.mjs';
import { pause } from './checkout-actions.mjs';
import { advancePayment, paymentReport } from './checkout-payment-actions.mjs';

export {
  noConsoleErrors, noUncaughtExceptions, noUnhandledPromiseRejections,
  cartCacheIsConsistent, cartBadgeEventuallyAgrees, checkoutBecomesUsable,
} from './checkout-specification.mjs';
export { campaignNeverPlacesOrders } from './checkout-fuzz-specification.mjs';

export const paymentSetup = checkoutExploration.when(() => !checkoutState.current.prepared);
export const paymentExploration = actions(() => (checkoutState.current.prepared
  && !paymentReport.current.pending && !paymentReport.current.error
  && paymentReport.current.stage !== 'complete' ? [advancePayment()] : [pause()]));

export const paymentSelectionSurvivesUpdates = always(() => (
  !paymentReport.current.error
  && Object.values(paymentReport.current.checks).every((check) => check.differences.length === 0)
));
export const paymentScenarioCompletes = eventually(() => paymentReport.current.stage === 'complete')
  .within(120, 'seconds');
