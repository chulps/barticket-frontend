/** Count only the server's unfiltered unresolved receivables, never visible rows. */
export const UNPAID_COUNT_QUERY = "?offset=0&limit=1&settlement_status=outstanding&settlement_status=partially_paid";
export type UnpaidCount = { count: number | null; stale: boolean };
export const UNKNOWN_UNPAID_COUNT: UnpaidCount = { count: null, stale: true };

export function createUnpaidCountReader(deps: {
  token: () => string | null;
  read: () => Promise<{total: number}>;
  publish: (snapshot: UnpaidCount) => void;
}) {
  let owner: string | null = null;
  let snapshot = UNKNOWN_UNPAID_COUNT;
  let revision = 0, active = false, queued = false, disposed = false;
  const publish = (next: UnpaidCount) => { snapshot = next; deps.publish(next); };
  async function refresh() {
    if (disposed) return;
    const token = deps.token();
    if (token !== owner) {
      owner = token;
      revision++;
      publish(UNKNOWN_UNPAID_COUNT);
    }
    if (!token) return;
    if (active) {
      queued = true;
      revision++;
      return;
    }
    active = true;
    const request = ++revision;
    try {
      const response = await deps.read();
      if (!disposed && request === revision && token === deps.token()) {
        if (!Number.isSafeInteger(response.total) || response.total < 0) throw new Error("Invalid receivable count");
        publish({count: response.total, stale: false});
      }
    } catch {
      if (!disposed && request === revision && token === deps.token()) publish({...snapshot, stale: true});
    } finally {
      active = false;
      if (queued && !disposed) {
        queued = false;
        void refresh();
      }
    }
  }
  function reset() {
    revision++;
    owner = null;
    publish(UNKNOWN_UNPAID_COUNT);
    void refresh();
  }
  function markStale() {
    if (disposed) return;
    revision++;
    queued = false;
    const token = deps.token();
    if (token !== owner) {
      owner = token;
      publish(UNKNOWN_UNPAID_COUNT);
    } else publish({...snapshot, stale: true});
  }
  return { refresh, reset, markStale, dispose: () => { disposed = true; revision++; queued = false; } };
}
