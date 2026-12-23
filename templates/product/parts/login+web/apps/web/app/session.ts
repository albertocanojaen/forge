import { type User, userSchema } from "@app/contracts";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

/** The person who opened the page. Everybody else goes to the login. */
export async function requireUser(): Promise<User> {
  const url = process.env.API_URL ?? "http://localhost:4000";
  const response = await fetch(`${url}/me`, {
    cache: "no-store",
    headers: { cookie: (await cookies()).toString() },
  });
  if (response.status === 401) redirect("/login");
  if (!response.ok) throw new Error(`The API answered ${response.status} for /me.`);
  return userSchema.parse(await response.json());
}
