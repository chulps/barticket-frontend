import { useEffect, useState } from "react";
import { getToken } from "../api/client";
import { ticketsApi } from "../api/tickets";
import { shouldPoll } from "../api/realtime";
import { createUnpaidCountReader, UNKNOWN_UNPAID_COUNT, UNPAID_COUNT_QUERY } from "./unpaidCount";

export function useUnpaidCount(authenticated: boolean) {
  const [owned, setOwned] = useState({ owner: null as string | null, snapshot: UNKNOWN_UNPAID_COUNT });
  useEffect(() => {
    if (!authenticated) return;
    const reader = createUnpaidCountReader({
      token: getToken, read: () => ticketsApi.receivables(UNPAID_COUNT_QUERY), publish: snapshot => setOwned({owner: getToken(), snapshot}),
    });
    let timer: number | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; void reader.refresh(); }, 80);
    };
    const onOffline = () => reader.markStale();
    const onVisibility = () => { if (document.visibilityState === "visible") refresh(); };
    const onAuth = () => reader.reset();
    const events = ["barticket-receivables-updated", "barticket-push", "focus", "online"];
    events.forEach(event => window.addEventListener(event, refresh));
    window.addEventListener("offline", onOffline);
    window.addEventListener("barticket-auth", onAuth);
    document.addEventListener("visibilitychange", onVisibility);
    const poll = window.setInterval(() => { if (shouldPoll()) refresh(); }, 20000);
    void reader.refresh();
    return () => {
      reader.dispose();
      events.forEach(event => window.removeEventListener(event, refresh));
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("barticket-auth", onAuth);
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearInterval(poll);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [authenticated]);
  return authenticated && owned.owner !== null && owned.owner === getToken() ? owned.snapshot : UNKNOWN_UNPAID_COUNT;
}
