export const PRODUCTS = [
  { id: "apple", name: "Apple", cents: 50 },
  { id: "bread", name: "Bread", cents: 250 },
  { id: "cheese", name: "Cheese", cents: 600 },
] as const;

/** Reads the quantity of each product from a query string. Anything that is not 0 to 99 is 0. */
export function readCart(query: URLSearchParams) {
  return PRODUCTS.map((product) => {
    const value = query.get(product.id) ?? "";
    return { ...product, quantity: /^\d{1,2}$/.test(value) ? Number(value) : 0 };
  });
}

export type Cart = ReturnType<typeof readCart>;

export function totalCents(cart: Cart): number {
  return cart.reduce((sum, line) => sum + line.cents * line.quantity, 0);
}

export function formatPrice(cents: number): string {
  return `€${(cents / 100).toFixed(2)}`;
}
