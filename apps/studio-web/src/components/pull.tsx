import { useState } from "react";
import { call, messageOf } from "../api.js";
import { Done, Out } from "./parts.js";

type Pull = { number: number; url: string };

export const PullDone = ({ pull }: { pull: Pull }) => (
  <Done>
    <Out href={pull.url}>Pull request #{pull.number}</Out> is open. It counts after you merge it.
  </Done>
);

/** Sends one request that opens a pull request. */
export function useSend(path: string) {
  const [state, setState] = useState<{ busy?: boolean; pull?: Pull; error?: string }>({});
  const send = async (body: unknown) => {
    setState({ busy: true });
    try {
      setState({ pull: await call<Pull>(path, "POST", body) });
    } catch (error) {
      setState({ error: messageOf(error) });
    }
  };
  return { ...state, send };
}
