// Client for the ACCS sandbox. Only guest carts are created and changed; no orders are placed.
export const SANDBOX_ENDPOINT = process.env.HEGEL_SANDBOX_ENDPOINT
  ?? 'https://na1-sandbox.api.commerce.adobe.com/2iVE9UAu5fDLqtjn39DZ9d/graphql';
const STORE_HEADERS = {
  'Content-Type': 'application/json',
  'Magento-Store-Code': 'main_website_store',
  'Magento-Store-View-Code': 'default',
  'Magento-Website-Code': 'base',
};

export const sandboxEnabled = process.env.HEGEL_SANDBOX === '1';

export async function gql(query, variables = {}) {
  const response = await fetch(SANDBOX_ENDPOINT, {
    method: 'POST', headers: STORE_HEADERS, body: JSON.stringify({ query, variables }),
  });
  return response.json();
}

export async function createGuestCart() {
  const { data } = await gql('mutation { createGuestCart { cart { id } } }');
  return data.createGuestCart.cart.id;
}

// The cart as Commerce stores it, read independently of any drop-in.
export async function storedCart(cartId) {
  const { data, errors } = await gql(`query ($cartId: String!) { cart(cart_id: $cartId) {
    total_quantity
    itemsV2 { items { uid quantity product { sku } prices { row_total { value } } } }
    prices { subtotal_excluding_tax { value } grand_total { value } }
    shipping_addresses {
      firstname street city country { code }
      available_shipping_methods { carrier_code amount { value } }
    }
    billing_address { firstname street city country { code } }
  } }`, { cartId });
  if (errors) throw new Error(errors.map(({ message }) => message).join('; '));
  return data.cart;
}

// The stored cart in the shape cartFromModel gives for a drop-in cart.
export const cartFromSandbox = (cart) => {
  const lines = Object.fromEntries(cart.itemsV2.items
    .map(({ product, quantity }) => [product.sku, quantity]));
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
    requests: [],
    held: [],
    inFlight: [],
  };
  transport.fetch = (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const operation = query.match(/(?:mutation|query)\s+(\w+)/)?.[1] ?? 'anonymous';
    const request = { operation, variables, errors: [] };
    transport.requests.push(request);
    const sent = chain.then(async () => {
      const response = await fetch(SANDBOX_ENDPOINT, {
        method: 'POST',
        headers: { ...STORE_HEADERS, ...Object.fromEntries(new Headers(init.headers ?? {})) },
        body: init.body,
      });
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
