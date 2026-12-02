export const signOutCartFields = `total_quantity
  itemsV2(pageSize: 100) {
    total_count
    items {
      quantity product { sku }
      ... on ConfigurableCartItem {
        configured_variant { sku }
        configurable_options { option_label value_label }
      }
    }
  }`;

export function cartQuantities(cart) {
  const items = cart?.itemsV2?.items;
  if (!Array.isArray(items) || cart.itemsV2.total_count !== items.length
    || !Number.isInteger(cart.total_quantity) || cart.total_quantity < 0) {
    throw new Error('Incomplete cart read.');
  }
  const lines = {};
  items.forEach((item) => {
    if (!item.product?.sku || !Number.isInteger(item.quantity) || item.quantity <= 0) {
      throw new Error('Invalid cart line.');
    }
    const options = (item.configurable_options || [])
      .map((option) => [option.option_label, option.value_label])
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const key = JSON.stringify([item.product.sku, item.configured_variant?.sku ?? null, options]);
    lines[key] = (lines[key] || 0) + item.quantity;
  });
  if (Object.values(lines).reduce((sum, quantity) => sum + quantity, 0) !== cart.total_quantity) {
    throw new Error('Inconsistent cart read.');
  }
  return lines;
}

export function compareMergedCart(customer, guest, actual) {
  const keys = new Set([...Object.keys(customer), ...Object.keys(guest), ...Object.keys(actual)]);
  return [...keys].filter((key) => (customer[key] || 0) + (guest[key] || 0) !== (actual[key] || 0))
    .map((key) => ({
      line: JSON.parse(key),
      expected: (customer[key] || 0) + (guest[key] || 0),
      actual: actual[key] || 0,
    }));
}
