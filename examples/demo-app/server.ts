import { createServer } from "node:http";
import { type Cart, formatPrice, readCart, totalCents } from "./cart.ts";

function page(cart: Cart): string {
  const rows = cart.map(
    ({ id, name, cents, quantity }) =>
      `<p><label>${name} (${formatPrice(cents)})
        <input type="number" name="${id}" min="0" max="99" value="${quantity}"></label></p>`,
  );
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Demo shop</title></head>
  <body>
    <h1>Demo shop</h1>
    <p>${escapeHtml(breadNote)}</p>
    <form>
      ${rows.join("\n      ")}
      <button>Update cart</button>
    </form>
    <p>Total: <output>${formatPrice(totalCents(cart))}</output></p>
  </body>
</html>
`;
}

const breadNote = "Today's \"fresh\" bread costs `less` than $(cheese).";

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const port = Number(process.env.PORT ?? 4310);

createServer((request, response) => {
  const [path, query] = (request.url ?? "/").split("?", 2);
  if (path !== "/") {
    response.writeHead(404).end("Not found");
    return;
  }
  response.setHeader("content-type", "text/html; charset=utf-8");
  response.end(page(readCart(new URLSearchParams(query))));
}).listen(port, "127.0.0.1", () => console.log(`Demo shop: http://127.0.0.1:${port}`));
