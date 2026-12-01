import { readFile } from 'node:fs/promises';

const config = JSON.parse(await readFile(new URL('../../config.json', import.meta.url), 'utf8'));
const settings = config.public.default;
const endpoint = settings['commerce-core-endpoint'];
if (!endpoint) throw new Error('Product discovery requires commerce-core-endpoint, not Catalog Service.');
const url = new URL(endpoint);
url.searchParams.set('query', `query FormalPaymentProducts {
  products(search: "", pageSize: 20) {
    items {
      sku name __typename stock_status
      price_range { minimum_price { final_price { value currency } } }
    }
  }
}`);
const response = await fetch(url, {
  headers: { Store: settings.headers.all.Store },
  signal: AbortSignal.timeout(30000),
});
if (!response.ok) throw new Error(`Commerce product query failed: HTTP ${response.status}`);
const body = await response.json();
if (body.errors?.length) throw new Error(body.errors.map((error) => error.message).join('; '));
const products = body.data.products.items
  .filter((item) => item.__typename === 'SimpleProduct' && item.stock_status === 'IN_STOCK')
  .slice(0, 3)
  .map((item) => ({
    sku: item.sku,
    name: item.name,
    price: item.price_range.minimum_price.final_price.value,
    currency: item.price_range.minimum_price.final_price.currency,
  }));
if (!products.length) throw new Error('No in-stock simple products were found in this page.');
console.info(JSON.stringify({
  source: endpoint, storeViewCode: settings.headers.all.Store, products,
}, null, 2));
