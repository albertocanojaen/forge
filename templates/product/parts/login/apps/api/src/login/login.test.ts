import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { userSchema } from "@app/contracts";
import { startTestApi, type TestApi, testPerson } from "../testing.ts";

let api: TestApi;
before(async () => {
  api = await startTestApi();
});
after(() => api.close());

const send = (path: string, body: unknown, headers = {}) =>
  fetch(`${api.url}/auth/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
    body: JSON.stringify(body),
  });
const me = (cookie = "") => fetch(`${api.url}/me`, { headers: { cookie } });
const ann = { email: "ann@example.com", password: "a long password", name: "Ann" };

test("a person can register, sign in and sign out", async () => {
  assert.equal((await send("sign-up/email", ann)).status, 200);
  const signedIn = await send("sign-in/email", ann);
  assert.equal(signedIn.status, 200);
  const set = signedIn.headers.getSetCookie().join();
  assert.match(set, /HttpOnly/i);
  assert.match(set, /SameSite=Lax/i);
  const cookie = signedIn.headers.getSetCookie().map((one) => one.split(";")[0]).join("; ");
  const response = await me(cookie);
  assert.equal(userSchema.parse(await response.json()).email, "ann@example.com");
  assert.equal((await send("sign-out", {}, { cookie })).status, 200);
  assert.equal((await me(cookie)).status, 401);
});

test("refuses a private request without a session or with a false one", async () => {
  assert.equal((await me()).status, 401);
  assert.equal((await me("better-auth.session_token=abc.def")).status, 401);
});

test("refuses a wrong password, a short one and another site", async () => {
  assert.equal((await send("sign-in/email", { ...ann, password: "another password" })).status, 401);
  const short = { ...ann, email: "bob@example.com", password: "short" };
  assert.equal((await send("sign-up/email", short)).status, 400);
  const other = { origin: "https://evil.example", cookie: "a=b" };
  assert.equal((await send("sign-in/email", ann, other)).status, 403);
});

test("keeps no password that can be read", async () => {
  const saved = await api.db.account.findFirstOrThrow();
  assert.ok(saved.password && !saved.password.includes(ann.password));
});

test("gives other tests a person who is signed in", async () => {
  const { headers, user } = await testPerson(api);
  const response = await fetch(`${api.url}/me`, { headers });
  assert.deepEqual(userSchema.parse(await response.json()), user);
});
