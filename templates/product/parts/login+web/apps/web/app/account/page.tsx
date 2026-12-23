import { requireUser } from "../session.ts";
import { SignOut } from "./sign-out.tsx";

export const dynamic = "force-dynamic";

export default async function Page() {
  const { name, email } = await requireUser();
  return (
    <main>
      <h1>Hello {name}</h1>
      <p>{email}</p>
      <SignOut />
    </main>
  );
}
