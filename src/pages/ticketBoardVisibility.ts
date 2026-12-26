import type { Ticket } from "../types/Ticket";

export type ShiftLookup = {
  status: "loading" | "ready" | "error";
  shiftId: number | null;
};

/** Open tickets retain their all-shift recovery behavior. Closed tickets
 * require a positively confirmed active shift, including after failures. */
export function ticketVisibleOnBoard(
  ticket: Pick<Ticket, "status" | "shiftId" | "serviceStatus" | "settlementStatus" | "balanceDue" | "deferredAt">,
  tab: Ticket["status"],
  lookup: ShiftLookup,
): boolean {
  if (ticket.status !== tab) return false;
  if (tab === "open") {
    // Deferred records may retain the legacy "open" status even though
    // service has ended. The Unpaid tickets screen owns collection/history.
    // Never hide active service, a missing balance or contradictory records.
    if (ticket.serviceStatus !== "completed") return true;
    if (ticket.settlementStatus === "written_off" && ticket.balanceDue === 0) return false;
    const owed = ticket.settlementStatus === "outstanding" || ticket.settlementStatus === "partially_paid";
    return !(owed && typeof ticket.deferredAt === "number" && Number.isFinite(ticket.deferredAt) &&
      ticket.deferredAt > 0 && typeof ticket.balanceDue === "number" &&
      Number.isSafeInteger(ticket.balanceDue) && ticket.balanceDue > 0);
  }
  return lookup.status === "ready" &&
    lookup.shiftId !== null &&
    ticket.shiftId === lookup.shiftId;
}
