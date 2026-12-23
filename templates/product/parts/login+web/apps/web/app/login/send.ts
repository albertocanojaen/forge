/** Calls the login of the API, and gives what went wrong. */
export async function send(path: string, body: Record<string, unknown>): Promise<string | undefined> {
  try {
    const response = await fetch(`/api/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) return undefined;
    if (response.status === 429) return "Too many tries. Wait a minute.";
    const answer: unknown = await response.json().catch(() => undefined);
    const known = typeof answer === "object" && answer !== null && "message" in answer;
    return known ? String(answer.message) : "This did not work. Try again.";
  } catch {
    return "There is no connection. Try again.";
  }
}
