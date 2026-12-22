import type { StaffDrinkRecipient } from "../types/Ticket";
import type { CustomDrinkPrice } from "../components/quickEntry";
import { freshTicketMotionEvent, ticketLifecycleMoves, type TicketListMotion } from "./ticketListMotion";
import { matchesPaymentAttempt, paymentAttemptRecovery } from "../components/paymentAttemptRecovery";
import { ApiError, getToken } from "../api/client";
import { ticketInvalidationId, mergeTicketDelta } from "./ticketDelta";
import { shouldPoll } from "../api/realtime";
// useTickets.ts
import { useEffect, useRef, useState } from "react";

// import types
import type { MenuItem, Prices } from "../types/Menu";
import type { CheckChange, PaymentCollection, PaymentType, Ticket } from "../types/Ticket";

// import api
import { COVER_ITEM_ID, ticketsApi, toTicket, type ApiTicket } from "../api/tickets";
import { readLocale, useI18n } from "../i18n";
import { notifyMutation } from "../utils/mutationFeedback";
import { ACTIVE_REFRESH_MS, isTicketRefreshDue } from "./ticketRefreshPolicy";
import { projectTicket, type OptimisticEdit } from "./optimisticTickets";
import { acceptBackgroundSnapshot } from "./refreshSafety";
import { provisionalTicket, resolveProvisionalTicket, removeProvisionalTicket } from "./optimisticOperations";

// the name input saves on every keystroke, so wait until typing pauses
const RENAME_DELAY_MS = 500;

function reportError(error: unknown) {
  // A timed-out write may already have committed. Avoid suggesting blind retries.
  console.warn("Ticket operation could not be confirmed", error);
  notifyMutation("error", readLocale() === "ja" ? "変更を確認できませんでした。再実行する前に伝票を確認してください。" : "Ticket update not confirmed. Check the ticket before retrying.");
}

export function useTickets(shiftId: number | null = null) {
  const { t, locale } = useI18n();
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [ticketsLoading, setTicketsLoading] = useState(true);
  const [ticketsError, setTicketsError] = useState(false);
  const [ticketMotion, setTicketMotion] = useState<TicketListMotion>({ sequence: 0, source: "initial", moves: [] });
  const motionSequence = useRef(0);
  const hasSnapshot = useRef(false);
  // Until the next accepted snapshot, an ambiguous local POST may own any new ID.
  const suppressNextLive = useRef(false);

  // latest tickets for async callbacks, which would otherwise see stale state
  const ticketsRef = useRef<Ticket[]>([]);
  // one request chain per ticket so rapid clicks build on the latest server state
  const queues = useRef(new Map<number, Promise<unknown>>());
  // Terminal operations (pay/cancel/reopen) must not accept new item, name or
  // quantity writes until their server outcome has been reconciled.
  const terminalPending = useRef(new Set<number>());
  // names typed but not saved yet; server responses must not overwrite them
  const pendingNames = useRef(new Map<number, string>());
  const renameTimers = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  // Server-confirmed data and pending projections are deliberately separate.
  const confirmed = useRef(new Map<number, Ticket>());
  const overlays = useRef(new Map<number, OptimisticEdit[]>());
  const nextKey = useRef(1);
  // Provisional IDs are fractional: backend item IDs (including negative staff-drink IDs) are integers.
  const nextTempId = useRef(-0.5);

  const project = (ticket: Ticket) => {
    const projected = projectTicket(ticket, overlays.current.get(ticket.id) ?? []);
    const pendingName = pendingNames.current.get(ticket.id);
    return pendingName === undefined ? projected : { ...projected, name: pendingName };
  };

  const display = (id: number) => {
    const base = confirmed.current.get(id);
    if (!base) return;
    const shown = project(base);
    commit(ticketsRef.current.some(ticket => ticket.id === id)
      ? ticketsRef.current.map(ticket => ticket.id === id ? shown : ticket)
      : [shown, ...ticketsRef.current]);
  };

  const addOverlay = (id: number, transform: (ticket: Ticket) => Ticket) => {
    if (!confirmed.current.has(id)) return null;
    const key = nextKey.current++;
    overlays.current.set(id, [...(overlays.current.get(id) ?? []), { key, transform }]);
    display(id);
    return key;
  };

  const dropOverlay = (id: number, key: number | null) => {
    if (key === null) return;
    const remaining = (overlays.current.get(id) ?? []).filter(op => op.key !== key);
    if (remaining.length) overlays.current.set(id, remaining);
    else overlays.current.delete(id);
  };

  // Protect local writes and in-flight edits from stale background snapshots.
  const pendingWrites = useRef(0);
  const localRevision = useRef(0);

  const commit = (next: Ticket[]) => {
    localRevision.current += 1;
    setTicketMotion({ sequence: ++motionSequence.current, source: "local", moves: [] });
    ticketsRef.current = next;
    setTickets(next);
  };

  const applyServerTicket = (api: ApiTicket): Ticket => {
    const fromServer = toTicket(api);
    confirmed.current.set(fromServer.id, fromServer);
    display(fromServer.id);
    return fromServer;
  };

  const enqueue = (
    ticketId: number,
    request: (current: Ticket | undefined) => Promise<ApiTicket> | null,
    transform?: (ticket: Ticket) => Ticket,
    terminalWrite = false,
    isCurrent: () => boolean = () => true,
    propagateError = false,
  ): Promise<Ticket | null> => {
    if (terminalPending.current.has(ticketId) && !terminalWrite) {
      return Promise.resolve(null);
    }
    const key = transform ? addOverlay(ticketId, transform) : null;
    pendingWrites.current += 1;
    localRevision.current += 1;
    const previous = queues.current.get(ticketId) ?? Promise.resolve();
    const next = previous.then(async () => {
      try {
        if (!isCurrent()) return null;
        const pending = request(confirmed.current.get(ticketId));
        if (pending === null) return null;
        const response = await pending;
        if (!isCurrent()) return null;
        dropOverlay(ticketId, key);
        return applyServerTicket(response);
      } catch (error) {
        if (!isCurrent()) return null;
        dropOverlay(ticketId, key);
        display(ticketId);
        reportError(error);
        // A timeout can still have committed: re-read before subsequent queued writes.
        try {
          const reconciled = await ticketsApi.get(ticketId);
          if (isCurrent()) applyServerTicket(reconciled);
        }
        catch (readError) { console.warn("Ticket reconciliation failed", readError); }
        if (isCurrent() && propagateError) throw error;
        return null;
      } finally {
        dropOverlay(ticketId, key);
        display(ticketId);
      }
    });
    const settled = next.finally(() => {
      pendingWrites.current -= 1;
    });
    // The caller may need a typed payment rejection, but a rejected link must
    // never poison the next explicit retry or ordered item edit.
    queues.current.set(ticketId, settled.catch(() => null));
    return settled;
  };

  // Refresh from the existing REST endpoint so other devices' changes appear
  // without a backend subscription or WebSocket connection.
  useEffect(() => {
    let cancelled = false;
    let fetching = false;
    let initialErrorReported = false;
    let lastActivityAt = Date.now();
    let lastRefreshAt = 0;
    let deferredRefresh: number | undefined;
    let pendingFull = true;
    let pendingLive = false;
    let pendingQuiet = true;
    let visibilityEpoch = 0;
    let motionArmedAt = Date.now();
    const seenMotionEvents = new Set<string>();
    const pendingIds = new Set<number>();
    const retryRead = () => {
      if (cancelled || deferredRefresh !== undefined) return;
      deferredRefresh = window.setTimeout(() => { deferredRefresh = undefined; void refresh(false); }, 250);
    };

    const refresh = async (full = true, reason?: "live" | "quiet") => {
      if (reason === "live") pendingLive = true;
      if (reason === "quiet") { pendingQuiet = true; pendingLive = false; }
      if (full) pendingFull = true;
      if (cancelled || document.visibilityState === "hidden") return;
      if (fetching || pendingWrites.current > 0) { retryRead(); return; }
      fetching = true;
      lastRefreshAt = Date.now();
      const revision = localRevision.current;
      const token = getToken();
      const fullRead = pendingFull;
      const liveRead = pendingLive && !pendingQuiet;
      const startedVisibilityEpoch = visibilityEpoch;
      pendingLive = false;
      pendingQuiet = false;
      const ids = [...pendingIds];
      pendingFull = false;
      pendingIds.clear();
      try {
        // All open tickets remain recoverable; closed history is scoped to the verified night.
        const list = fullRead
          ? await ticketsApi.list({ include_open: true, ...(shiftId === null ? {} : {shift_id: shiftId}) })
          : (await Promise.all(ids.map(async id => {
              try { return await ticketsApi.get(id); }
              catch (error) { if (error instanceof ApiError && error.status === 404) return null; throw error; }
            }))).filter((ticket): ticket is ApiTicket => ticket !== null);
        const incoming = list.map(toTicket);
        const snapshot = fullRead ? incoming.sort((a,b) => b.id - a.id)
          : mergeTicketDelta([...confirmed.current.values()], ids, incoming, shiftId);
        const loaded = acceptBackgroundSnapshot(snapshot, {
          startedRevision: revision,
          currentRevision: localRevision.current,
          pendingWrite: pendingWrites.current > 0,
          cancelled: cancelled || token !== getToken(),
        });
        if (loaded === null) { pendingFull = true; pendingQuiet = true; retryRead(); return; }
        setTicketsError(false);
        // Never overwrite a name being edited or awaiting its debounced save.
        const next = loaded.map((ticket) => {
          const pendingName = pendingNames.current.get(ticket.id);
          return pendingName === undefined ? ticket : { ...ticket, name: pendingName };
        });
        const source = !hasSnapshot.current ? "initial" : liveRead && !suppressNextLive.current && startedVisibilityEpoch === visibilityEpoch && document.visibilityState === "visible" ? "live" : "quiet";
        setTicketMotion({ sequence: ++motionSequence.current, source,
          moves: source === "live" ? ticketLifecycleMoves([...confirmed.current.values()], loaded) : [] });
        hasSnapshot.current = true;
        if (fullRead) suppressNextLive.current = false;
        confirmed.current = new Map(loaded.map(ticket => [ticket.id, ticket]));
        ticketsRef.current = next;
        setTickets(next);
      } catch (error) {
        pendingQuiet = true;
        pendingFull = true; // An uncertain partial read requires authoritative scoped resync.
        if (!cancelled) {
          setTicketsError(true);
          if (!initialErrorReported) {
            initialErrorReported = true;
            reportError(error);
          } else console.warn("Unable to refresh tickets", error);
        }
      } finally {
        if (!cancelled) setTicketsLoading(false);
        fetching = false;
        if (pendingIds.size) retryRead();
      }
    };

    void refresh(true, "quiet");
    // A lightweight timer only checks whether a request is due. It does not
    // make a network request on every tick.
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (shouldPoll() && isTicketRefreshDue(now, lastActivityAt, lastRefreshAt, document.visibilityState === "visible")) {
        void refresh(true, "quiet");
      }
    }, ACTIVE_REFRESH_MS);
    const markActivity = () => { lastActivityAt = Date.now(); };
    const onFocus = () => {
      visibilityEpoch += 1;
      motionArmedAt = Date.now();
      markActivity();
      void refresh(true, "quiet");
    };
    const onPush = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      const eventId = freshTicketMotionEvent(detail, Date.now(), motionArmedAt);
      const fresh = eventId !== null && !seenMotionEvents.has(eventId) && document.visibilityState === "visible";
      if (eventId) {
        seenMotionEvents.add(eventId);
        if (seenMotionEvents.size > 200) seenMotionEvents.delete(seenMotionEvents.values().next().value!);
      }
      const id = ticketInvalidationId((event as CustomEvent).detail);
      if (id === null) {
        if (detail?.live === true || fresh) { markActivity(); void refresh(true, "live"); }
        else onFocus();
        return;
      }
      if (fresh) pendingLive = true;
      else pendingQuiet = true; // Mixed stale/live batches must not animate backfilled rows.
      pendingIds.add(id);
      if (pendingIds.size > 50) { pendingFull = true; pendingIds.clear(); }
      markActivity();
      // A burst of reliable hints becomes one bounded read batch. Legacy/realtime
      // scope-only events, reconnects and fallback timers still replace the scope.
      retryRead();
    };
    const onVisibility = () => {
      visibilityEpoch += 1;
      motionArmedAt = Date.now();
      pendingQuiet = true;
      pendingLive = false;
      if (document.visibilityState === "visible") {
        markActivity();
        void refresh(true, "quiet");
      }
    };
    window.addEventListener("pointerdown", markActivity, { passive: true });
    window.addEventListener("keydown", markActivity);
    window.addEventListener("focus", onFocus);
    window.addEventListener("barticket-auth", onFocus);
    window.addEventListener("barticket-push", onPush);
    window.addEventListener("barticket-api-restored", onFocus);
    window.addEventListener("barticket-retry-tickets", onFocus);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (deferredRefresh !== undefined) window.clearTimeout(deferredRefresh);
      window.removeEventListener("pointerdown", markActivity);
      window.removeEventListener("keydown", markActivity);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("barticket-auth", onFocus);
      window.removeEventListener("barticket-push", onPush);
      window.removeEventListener("barticket-api-restored", onFocus);
      window.removeEventListener("barticket-retry-tickets", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [shiftId]);

  // Ticket actions
  const updateItemQuantity = (
    ticketId: number,
    itemId: number,
    change: number,
  ) => {
    if (!Number.isInteger(itemId)) return; // Provisional rows must resolve before editing.
    void enqueue(ticketId, (current) => {
      const item = current?.items.find((i) => i.id === itemId);
      if (!item) return null;

      const quantity = Math.max(1, item.quantity + change);
      if (quantity === item.quantity) return null;

      return item.type === "cover"
        ? ticketsApi.setGuests(ticketId, quantity)
        : ticketsApi.updateItem(ticketId, itemId, { quantity });
    }, ticket => ({ ...ticket, items: ticket.items.map(item => {
      if (item.id !== itemId) return item;
      const quantity = Math.max(1, item.quantity + change);
      // Optimistic count changes must not temporarily re-charge waived covers.
      const waived = item.type === "cover" ? Math.min(quantity, (ticket.waivedCoverCount ?? 0) + (ticket.returningGuestCount ?? 0)) : 0;
      return { ...item, quantity, subtotal: (quantity - waived) * item.unit_price };
    }) })).then(saved => {
      if (saved) notifyMutation("success", locale === "ja" ? "数量を更新しました" : "Quantity updated");
    });
  };

  /** #91 cover changes are server-authoritative and serialized with other ticket writes. */
  const adjustCover = async (ticketId: number, adjustment: {
    returning_guest_count: number;
    waived_cover_count: number;
    returning_from_ticket_id: number | null;
    reason: string;
  }): Promise<boolean> => {
    if (!Number.isSafeInteger(ticketId) || terminalPending.current.has(ticketId)) return false;
    const current = confirmed.current.get(ticketId);
    const returning = adjustment.returning_guest_count, waived = adjustment.waived_cover_count;
    if (!current || current.status !== "open" ||
        !Number.isSafeInteger(returning) || !Number.isSafeInteger(waived) ||
        returning < 0 || waived < 0 || returning + waived > (current.guestCount ?? 0) ||
        (returning > 0) !== (adjustment.returning_from_ticket_id !== null) ||
        !adjustment.reason.trim() || adjustment.reason.trim().length > 255) return false;

    const saved = await enqueue(ticketId, () => ticketsApi.adjustCover(ticketId, adjustment));
    if (saved) notifyMutation("success", locale === "ja" ? "カバーチャージ調整を保存しました" : "Cover adjustment saved");
    return saved !== null;
  };

  const updateItemPrice = async (ticketId: number, itemId: number, price: number): Promise<boolean> => {
    if (itemId === COVER_ITEM_ID) {
      window.alert(t("coverPriceFixed"));
      return false;
    }
    if (!Number.isSafeInteger(price) || price < 0) {
      window.alert(t("priceMinimum"));
      return false;
    }
    if (!Number.isInteger(itemId)) return false;
    const saved = await enqueue(ticketId, () =>
      ticketsApi.updateItem(ticketId, itemId, { unit_price: price }),
      ticket => ({ ...ticket, items: ticket.items.map(item => item.id === itemId
        ? { ...item, unit_price: price, price_override: true, subtotal: item.quantity * price } : item) }),
    );
    if (saved) notifyMutation("success", locale === "ja" ? "価格を保存しました" : "Price saved");
    return saved !== null;
  };

  const addItemToTicket = (
    ticketId: number,
    menuItem: MenuItem,
    priceKey: keyof Prices,
    quantity = 1,
    custom?: CustomDrinkPrice,
  ): Promise<boolean> => {
    if (menuItem.inStock === false || quantity < 1) return Promise.resolve(false);
    const price = custom?.unitPrice ?? menuItem.prices?.[priceKey];
    if (typeof price !== "number") return Promise.resolve(false);
    const temporaryId = nextTempId.current--;
    return enqueue(ticketId, () => custom
      ? ticketsApi.addCustomPriceItem(ticketId, menuItem.id, priceKey, quantity, custom.unitPrice, custom.requestKey)
      : ticketsApi.addItem(ticketId, menuItem.id, priceKey, quantity),
      ticket => ({ ...ticket, items: [...ticket.items, {
        id: temporaryId, type: "menu", menu_item_id: menuItem.id, price_key: priceKey,
        name: menuItem.name, unit_price: price, quantity, subtotal: price * quantity,
        price_override: custom !== undefined,
      }] })).then(saved => saved !== null);
  };

  const addStaffDrinkToTicket = (
    ticketId: number, staffId: StaffDrinkRecipient, menuItemId: number | null, priceKey: string, quantity: number,
    details?: { name: string; staffName: string; price: number },
  ): Promise<boolean> => {
    const temporaryId = nextTempId.current--;
    return enqueue(ticketId, () => typeof staffId === "number"
      ? ticketsApi.addStaffDrink(ticketId, staffId, menuItemId, priceKey, quantity)
      : ticketsApi.addGuestStaffDrink(ticketId, staffId.guestRecipientId, menuItemId, priceKey, quantity, staffId.requestKey),
      details && Number.isFinite(details.price)
        ? ticket => ({ ...ticket, items: [...ticket.items, {
            id: temporaryId, type: "menu", menu_item_id: menuItemId, price_key: priceKey,
            staff_drink: true, staff_name: details.staffName, drink_name: details.name,
            ...(typeof staffId === "number" ? {} : { guest_recipient_id: staffId.guestRecipientId }),
            name: details.name, unit_price: details.price, quantity,
            subtotal: details.price * quantity,
          }] })
        : undefined).then(saved => saved !== null);
  };

  const flushRename = (ticketId: number) => {
    const timer = renameTimers.current.get(ticketId);
    if (timer === undefined) return;

    clearTimeout(timer);
    renameTimers.current.delete(ticketId);
    saveName(ticketId);
  };

  const saveName = (ticketId: number) => {
    const name = pendingNames.current.get(ticketId);
    if (name === undefined) return;

    void enqueue(ticketId, () => ticketsApi.rename(ticketId, name)).then(async (saved) => {
      if (pendingNames.current.get(ticketId) !== name) return;

      pendingNames.current.delete(ticketId);
      if (saved) {
        notifyMutation("success", locale === "ja" ? "伝票名を保存しました" : "Ticket name saved");
      }
      if (saved === null) {
        // Save failed: show the name the backend actually has.
        try {
          applyServerTicket(await ticketsApi.get(ticketId));
        } catch (error) {
          reportError(error);
        }
      }
    });
  };

  const updateTicketName = (ticketId: number, name: string) => {
    if (terminalPending.current.has(ticketId)) return;
    pendingNames.current.set(ticketId, name);
    commit(
      ticketsRef.current.map((ticket) =>
        ticket.id === ticketId ? { ...ticket, name } : ticket,
      ),
    );

    clearTimeout(renameTimers.current.get(ticketId));
    renameTimers.current.set(
      ticketId,
      setTimeout(() => {
        renameTimers.current.delete(ticketId);
        saveName(ticketId);
      }, RENAME_DELAY_MS),
    );
  };

  const removeItemFromTicket = (ticketId: number, itemId: number) => {
    if (itemId === COVER_ITEM_ID) {
      window.alert(t("coverCannotRemove"));
      return;
    }

    if (!Number.isInteger(itemId)) return;
    void enqueue(ticketId, () => ticketsApi.removeItem(ticketId, itemId),
      ticket => ({ ...ticket, items: ticket.items.filter(item => item.id !== itemId) }))
      .then(saved => { if (saved) notifyMutation("success", locale === "ja" ? "商品を削除しました" : "Item removed"); });
  };

  // Creating a ticket is optimistic only until the server assigns an ID.
  // No item editing, payment, or other writes are allowed on temporary IDs.
  const creating = useRef(false);
  const createTicket = (): { temporaryId: number; completion: Promise<Ticket | null> } | null => {
    if (creating.current) return null; // Guard double clicks synchronously.
    creating.current = true;
    suppressNextLive.current = true;
    const temporaryId = nextTempId.current--;
    const now = Date.now() / 1000;
    const placeholder = provisionalTicket(temporaryId, now);

    pendingWrites.current += 1;
    commit([placeholder, ...ticketsRef.current]);
    const completion = (async (): Promise<Ticket | null> => {
      try {
        const response = await ticketsApi.create();
        // Replace the temporary row atomically, avoiding duplicate tickets.
        const saved = toTicket(response);
        notifyMutation("success", locale === "ja" ? "伝票を作成しました" : "Ticket created");
        confirmed.current.set(saved.id, saved);
        commit(resolveProvisionalTicket(ticketsRef.current, temporaryId, project(saved)));
        return saved;
      } catch (error) {
        // Remove only the temporary row; leave other tickets and navigation alone.
        commit(removeProvisionalTicket(ticketsRef.current, temporaryId));
        reportError(error);
        // An ambiguous network failure might still have created the ticket:
        // never retry POST automatically, and require user reconciliation.
        return null;
      } finally {
        creating.current = false;
        pendingWrites.current -= 1;
      }
    })();
    return { temporaryId, completion };
  };

  // Financial and terminal transitions cannot be queued twice by double taps.
  // A transport timeout may still have committed; never replay automatically.
  const terminalMutation = (
    ticketId: number,
    expected: "open" | "closed" | "retry",
    request: () => Promise<Ticket | null>,
  ): Promise<Ticket | null> => {
    const status = confirmed.current.get(ticketId)?.status;
    if (!Number.isSafeInteger(ticketId) || terminalPending.current.has(ticketId) ||
        (expected === "open" ? status !== "open" : expected === "retry" ? status === undefined : status === undefined || status === "open")) {
      return Promise.resolve(null);
    }
    // Flush the existing name first, before blocking all new edits. The
    // queued terminal write then observes the updated server state.
    flushRename(ticketId);
    terminalPending.current.add(ticketId);
    return request().finally(() => terminalPending.current.delete(ticketId));
  };

  // Lock both sides of a combine in the shared write path, not just the dialog.
  // Never replace the revisions the operator reviewed with fresher revisions.
  const rearrangeCheck = async (ticketId: number, change: CheckChange, key: string) => {
    const ids = change.kind === "combine" ? [ticketId, change.body.source_ticket_id] : [ticketId];
    if (new Set(ids).size !== ids.length || ids.some(id =>
      !Number.isSafeInteger(id) || terminalPending.current.has(id))) {
      throw new ApiError(409, "Ticket update already in progress");
    }
    ids.forEach(flushRename);
    ids.forEach(id => terminalPending.current.add(id));
    pendingWrites.current += 1;
    localRevision.current += 1;
    const token = getToken();
    const isCurrent = () => getToken() === token;
    try {
      await Promise.all(ids.map(id => queues.current.get(id)));
      if (!isCurrent()) throw new ApiError(401, "Session changed");
      const response = change.kind === "split"
        ? await ticketsApi.split(ticketId, change.body, key)
        : await ticketsApi.combine(ticketId, change.body, key);
      if (!isCurrent()) throw new ApiError(401, "Session changed");
      const next = applyServerTicket(response);
      // A consumed source might be archived or absent. The full list is
      // authoritative either way; failed reconciliation never replays a write.
      await Promise.allSettled([...new Set([...ids, next.id])].map(async id => {
        const refreshed = await ticketsApi.get(id);
        if (isCurrent()) applyServerTicket(refreshed);
      }));
      if (!isCurrent()) throw new ApiError(401, "Session changed");
      notifyMutation("success", change.kind === "split"
        ? (locale === "ja" ? "伝票を分けました" : "Check split")
        : (locale === "ja" ? "伝票をまとめました" : "Checks combined"));
      return next;
    } finally {
      ids.forEach(id => terminalPending.current.delete(id));
      pendingWrites.current -= 1;
      if (isCurrent()) window.dispatchEvent(new Event("barticket-retry-tickets"));
    }
  };

  const cancelTicket = (ticketId: number) =>
    terminalMutation(ticketId, "open", () => enqueue(ticketId, () => ticketsApi.cancel(ticketId), undefined, true))
      .then(saved => { if (saved) notifyMutation("success", locale === "ja" ? "伝票をキャンセルしました" : "Ticket cancelled"); return saved; });

  const payTicket = (ticketId: number, paymentType: PaymentType, amount?: number, idempotencyKey?: string, collection?: PaymentCollection) => {
    const attempt = paymentAttemptRecovery.get(ticketId);
    const session = paymentAttemptRecovery.session();
    const exactAttempt = matchesPaymentAttempt(attempt, idempotencyKey, paymentType, amount, collection);
    // A rename may be ahead of this write. Do not send or reconcile the old
    // account's collection after auth invalidates its recovery identity.
    const isCurrent = () => paymentAttemptRecovery.session() === session && (!attempt || (exactAttempt && paymentAttemptRecovery.isCurrent(ticketId, attempt)));
    return terminalMutation(ticketId, exactAttempt && attempt && paymentAttemptRecovery.wasUncertain(attempt) ? "retry" : "open", () => enqueue(ticketId, () =>
      ticketsApi.pay(ticketId, paymentType, amount, idempotencyKey, collection), undefined, true, isCurrent, true));
  };

  const deferTicket = (ticketId: number, body: {
    reason: string; confirmed_balance: number; note?: string; follow_up_date?: string;
  }) => terminalMutation(ticketId, "open", () =>
    enqueue(ticketId, () => ticketsApi.deferPayment(ticketId, body), undefined, true))
      .then(saved => {
        if (saved) {
          notifyMutation("success", locale === "ja" ? "未払い残高を繰り越しました" : "Unpaid balance carried forward");
          window.dispatchEvent(new Event("barticket-retry-tickets"));
          window.dispatchEvent(new Event("barticket-shift-updated"));
        }
        return saved !== null;
      });

  const reopenTicket = (ticketId: number, reason: "customer_returned" | "closed_by_mistake" = "customer_returned") =>
    terminalMutation(ticketId, "closed", () => enqueue(ticketId, () => ticketsApi.reopen(ticketId, reason), undefined, true))
      .then(saved => { if (saved) notifyMutation("success", locale === "ja" ? "伝票を再開しました" : "Ticket reopened"); return saved; });

  return {
    tickets,
    ticketsLoading,
    ticketsError,
    ticketMotion,
    updateItemQuantity,
    adjustCover,
    updateItemPrice,
    addItemToTicket,
    addStaffDrinkToTicket,
    updateTicketName,
    removeItemFromTicket,
    createTicket,
    cancelTicket,
    payTicket,
    deferTicket,
    reopenTicket,
    rearrangeCheck,
  };
}

