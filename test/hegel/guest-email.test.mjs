// Guest emails. The checkout drop-in's email APIs run against the cart model and, with
// HEGEL_SANDBOX=1, against the ACCS sandbox, where the model's email rule (email.mjs) is also
// compared with Commerce's:
//   HEGEL_SANDBOX=1 node --test test/hegel/guest-email.test.mjs
// Each sandbox case uses a fresh guest cart, or a fresh customer deleted after the run.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { CUSTOMER_EMAIL, createCartBackend } from './cart-harness.mjs';
import { availabilityError, emailError, emailInput } from './email.mjs';
import { knownGap } from './known-gap.mjs';
import { loadCartAndCheckout } from './page-harness.mjs';
import {
  createGuestCart, gql, sandboxEnabled, sandboxFetch,
} from './sandbox.mjs';
import { removeCustomers, sandboxCustomer } from './address-book.mjs';

const skip = !sandboxEnabled && 'set HEGEL_SANDBOX=1 to run against the ACCS sandbox';
const settings = {
  testCases: Number(process.env.HEGEL_TEST_CASES || 100),
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};
const sandboxSettings = { ...settings, testCases: Number(process.env.HEGEL_TEST_CASES || 50) };
const { Phase } = hegel;
const unshrunk = { phases: [Phase.Explicit, Phase.Reuse, Phase.Generate] };

after(removeCustomers);

const modelTransport = async () => Object.assign(createCartBackend(), {
  cartId: 'cart-1', tickMs: 0,
});
const sandboxTransport = async () => Object.assign(sandboxFetch(), {
  cartId: await createGuestCart(),
});

// Checkout asks whether an email is free while a guest types it: Commerce answers for an email
// it accepts and refuses any other; the drop-in refuses an empty one without asking.
const availability = 'the checkout drop-in reports an email available exactly when Commerce accepts it';
async function runAvailability(newTransport, testSettings) {
  const page = await loadCartAndCheckout(await newTransport());
  await hegel.testAsync(async (tc) => {
    const email = tc.draw(emailInput, 'email');
    const outcome = await page.isEmailAvailable(email).then((available) => available, () => 'refused');
    assert.equal(outcome, availabilityError(email) ? 'refused' : true, `isEmailAvailable(${JSON.stringify(email)})`);
  }, testSettings);
}

test(availability, async () => {
  await runAvailability(modelTransport, settings);
});

test(`sandbox: ${availability}`, { skip }, async () => {
  await runAvailability(sandboxTransport, sandboxSettings);
});

const SET = `mutation setGuestEmail($cartId: String!, $email: String!) {
  setGuestEmailOnCart(input: { cart_id: $cartId, email: $email }) { cart { email } } }`;
const READ = 'query getCart($cartId: String!) { cart(cart_id: $cartId) { email } }';

// The same emails go to a model cart and a sandbox cart, a guest's or a signed-in customer's;
// each response and the email stored after must agree. A customer cart's email is the
// customer's, whichever side it is on.
test('sandbox: the in-memory guest email behaves like Commerce', { skip }, async () => {
  await hegel.testAsync(async (tc) => {
    const signedIn = tc.draw(gs.booleans(), 'signed in');
    const customer = signedIn ? await sandboxCustomer([]) : null;
    const backend = createCartBackend({ signedIn });
    const sides = {
      model: {
        cartId: signedIn ? 'customer-cart' : 'cart-1',
        customerEmail: CUSTOMER_EMAIL,
        send: async (query, variables) => (await backend.fetch('https://commerce.test/graphql', {
          method: 'POST', body: JSON.stringify({ query, variables }),
        })).json(),
      },
      sandbox: {
        cartId: signedIn ? (await customer.cart()).id : await createGuestCart(),
        customerEmail: customer?.email,
        send: (query, variables) => gql(query, variables, customer ?? {}),
      },
    };
    const outcome = ({ data, errors }) => ({
      error: errors?.map(({ message, extensions }) => ({ message, category: extensions?.category }))
        ?? null,
      email: data?.setGuestEmailOnCart?.cart?.email ?? null,
    });
    const stored = async (side) => {
      const { email } = (await side.send(READ, { cartId: side.cartId })).data.cart;
      return email === side.customerEmail ? 'the customer\'s' : email;
    };
    const emails = tc.draw(gs.arrays(emailInput, { minSize: 1, maxSize: 3 }), 'emails');
    await emails.reduce(async (previous, email) => {
      await previous;
      const [model, sandbox] = await Promise.all([sides.model, sides.sandbox]
        .map(async (side) => outcome(await side.send(SET, { cartId: side.cartId, email }))));
      assert.deepEqual(model, sandbox, `setGuestEmailOnCart(${JSON.stringify(email)}) answers like Commerce`);
    }, Promise.resolve());
    assert.equal(await stored(sides.model), await stored(sides.sandbox), 'the stored email is Commerce\'s');
  }, sandboxSettings);
});

// The login form sends any email its own check accepts, but that check is looser than
// Commerce's: `a,b@ex.com`, `a@-ex.com` or a 65-character local part pass it, and the guest
// sees a cart sync error rather than an invalid-email message. (It is also stricter elsewhere:
// `ä@ex.com` and `a@ex.c_m` are refused by the form, yet Commerce accepts them.)
const formEmails = 'Commerce accepts every email the checkout login form accepts';
// The form's own pattern (`checkout.f` in the drop-in, case-insensitive), so most drawn
// emails pass the form; formAcceptsEmail stays the oracle should the drop-in change it.
const FORM_ATOM = "[a-zA-Z0-9,!#$%&'*+/=?^_`{|}~-]+";
const formShaped = gs.fromRegex(`${FORM_ATOM}(\\.${FORM_ATOM})*@([a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}`);
async function runFormEmails(rejects, testSettings) {
  const page = await loadCartAndCheckout(await modelTransport());
  await hegel.testAsync(async (tc) => {
    const email = tc.draw(gs.oneOf(formShaped, emailInput), 'email');
    if (!page.formAcceptsEmail(email)) return;
    assert.ok(!await rejects(email), `Commerce rejects ${JSON.stringify(email)}, which the checkout form accepts`);
  }, testSettings);
}

test(`known gap (form emails): ${formEmails}`, async () => {
  await knownGap(
    () => runFormEmails(async (email) => emailError(email) !== null, { ...settings, ...unshrunk }),
    /^Commerce rejects .*, which the checkout form accepts$/,
  );
});

test(`sandbox: ${formEmails}`, { skip, todo: 'known drop-in gap: the login form accepts emails Commerce rejects' }, async () => {
  const cartId = await createGuestCart();
  await runFormEmails(
    async (email) => Boolean((await gql(SET, { cartId, email })).errors),
    { ...sandboxSettings, ...unshrunk },
  );
});
