// Client for the ACCS sandbox. Guest carts and throwaway customers are created and changed; no
// orders are placed.
export const SANDBOX_ENDPOINT = process.env.HEGEL_SANDBOX_ENDPOINT
  ?? 'https://na1-sandbox.api.commerce.adobe.com/2iVE9UAu5fDLqtjn39DZ9d/graphql';
const STORE_HEADERS = {
  'Content-Type': 'application/json',
  'Magento-Store-Code': 'main_website_store',
  'Magento-Store-View-Code': 'default',
  'Magento-Website-Code': 'base',
};

export const sandboxEnabled = process.env.HEGEL_SANDBOX === '1';

export async function gql(query, variables = {}, { token } = {}) {
  const response = await fetch(SANDBOX_ENDPOINT, {
    method: 'POST',
    headers: { ...STORE_HEADERS, ...(token && { Authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ query, variables }),
  });
  return response.json();
}

export async function createGuestCart() {
  const { data } = await gql('mutation { createGuestCart { cart { id } } }');
  return data.createGuestCart.cart.id;
}

// The cart as Commerce stores it, read independently of any drop-in.
const METHOD = `carrier_code carrier_title method_code method_title amount { value }
  price_excl_tax { value } price_incl_tax { value }`;
// Shipping comes before any prices, so a restored shipping method reads as checkout sees it
// (see `repricesSelectedMethod` in cart-harness.mjs).
export async function storedCart(cartId, { token } = {}) {
  const { data, errors } = await gql(`query ($cartId: String!) { cart(cart_id: $cartId) {
    total_quantity is_virtual email
    shipping_addresses {
      id firstname lastname street city postcode region { code } country { code }
      available_shipping_methods { ${METHOD} }
      selected_shipping_method { ${METHOD} }
    }
    itemsV2 { items {
      uid quantity product { sku } prices { row_total { value } }
      ... on ConfigurableCartItem { configured_variant { sku } }
    } }
    prices { subtotal_excluding_tax { value } grand_total { value } }
    billing_address { id firstname lastname street city postcode region { code } country { code } }
  } }`, { cartId }, { token });
  if (errors) throw new Error(errors.map(({ message }) => message).join('; '));
  return data.cart;
}

// A throwaway customer for sign-in tests; `remove` deletes the account again.
export async function createCustomer() {
  const email = `hegel-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = `Hegel-${crypto.randomUUID()}`;
  const created = await gql(`mutation ($input: CustomerCreateInput!) {
    createCustomerV2(input: $input) { customer { email } } }`, {
    input: {
      email, password, firstname: 'Hegel', lastname: 'Test',
    },
  });
  if (created.errors) throw new Error(created.errors.map(({ message }) => message).join('; '));
  const { data } = await gql(`mutation ($email: String!, $password: String!) {
    generateCustomerToken(email: $email, password: $password) { token } }`, { email, password });
  const { token } = data.generateCustomerToken;
  return {
    email,
    token,
    cart: async () => (await gql(`{ customerCart { id total_quantity
      itemsV2 { items { quantity product { sku } } } } }`, {}, { token })).data.customerCart,
    remove: () => gql('mutation { deleteCustomer }', {}, { token }),
  };
}

// The stored cart in the shape cartFromModel gives for a drop-in cart.
// Lines are keyed by SKU, or by variant SKU for configurable products.
export const lineSku = ({ product, configured_variant: variant }) => variant?.sku ?? product.sku;

export const cartFromSandbox = (cart) => {
  const lines = Object.fromEntries(cart.itemsV2.items
    .map((item) => [lineSku(item), item.quantity]));
  const totalQuantity = Object.values(lines).reduce((sum, quantity) => sum + quantity, 0);
  return { lines, totalQuantity };
};

// A fetch for drop-ins that talks to the sandbox. Requests reach Commerce in the order they
// are sent, one at a time, so commit order is known. With `holdResponses`, each real response
// is kept until the test delivers it, as a slow network might. `hold` chooses which operations
// to hold; by default, every mutation.
const isMutation = (operation) => operation.endsWith('MUTATION');
export function sandboxFetch({ holdResponses = false, hold = isMutation } = {}) {
  let chain = Promise.resolve();
  const transport = {
    hold: holdResponses ? hold : () => false,
    // The customer token the storefront sends once signed in.
    token: null,
    requests: [],
    held: [],
    inFlight: [],
  };
  transport.fetch = (url, init = {}) => {
    // Cacheable queries, such as the store config, are sent with GET.
    const { search } = new URL(url);
    const { query, variables } = init.body
      ? JSON.parse(init.body)
      : { query: new URLSearchParams(search).get('query') };
    const operation = query.match(/(?:mutation|query)\s+(\w+)/)?.[1] ?? 'anonymous';
    const request = { operation, variables, errors: [] };
    transport.requests.push(request);
    const sent = chain.then(async () => {
      const headers = {
        ...STORE_HEADERS,
        ...Object.fromEntries(new Headers(init.headers ?? {})),
        ...(transport.token && { authorization: `Bearer ${transport.token}` }),
      };
      const response = init.body
        ? await fetch(SANDBOX_ENDPOINT, { method: 'POST', headers, body: init.body })
        : await fetch(`${SANDBOX_ENDPOINT}${search}`, { method: 'GET', headers });
      const text = await response.text();
      const body = JSON.parse(text);
      const userErrors = Object.values(body.data ?? {})
        .flatMap((field) => field?.user_errors ?? field?.errors ?? []);
      request.errors = [...(body.errors ?? []), ...userErrors];
      return text;
    });
    chain = sent.catch(() => {});
    transport.inFlight.push(sent);
    const toResponse = (text) => new Response(text, { headers: { 'content-type': 'application/json' } });
    if (!transport.hold(operation)) return sent.then(toResponse);
    return new Promise((resolve, reject) => {
      transport.held.push(Object.assign(
        () => sent.then((text) => resolve(toResponse(text)), reject),
        { operation },
      ));
    });
  };
  transport.deliver = (index) => transport.held.splice(index, 1)[0]();
  transport.heldIndex = (operation) => transport.held
    .findIndex((response) => response.operation === operation);
  transport.settle = async () => {
    while (transport.held.length > 0) transport.deliver(0);
    await Promise.allSettled(transport.inFlight);
  };
  return transport;
}
