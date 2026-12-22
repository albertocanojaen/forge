## Story

As a customer, I want a discount on a large cart, so that I have a reason to buy more.

## Acceptance criteria

- AC1: Given a cart of €20.00 or more, when the total is calculated, then it is 10% lower: 8 breads cost €18.00.
- AC2: Given a cart below €20.00, when the total is calculated, then it does not change: 39 apples cost €19.50.
- AC3: Given 8 breads in the cart, when I look at the demo shop, then the page shows "Discount: €2.00".

## Read first

- `examples/demo-app/cart.ts`
- `examples/demo-app/cart.spec.ts`
- `examples/demo-app/page.spec.ts`

## Out of scope

- Discount codes
- Changes outside `examples/demo-app/`
