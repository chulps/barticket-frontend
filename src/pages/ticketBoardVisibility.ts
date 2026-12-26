import type { Ticket } from "../types/Ticket";

export type ShiftLookup = {
  status: "loading" | "ready" | "error";
  shiftId: number | null;
};

/** Open tickets retain their all-shift recovery behavior. Closed tickets
 * require a positively confirmed active shift, including after failures. */
export function ticketVisibleOnBoard(
  ticket: Pick<Ticket, "status" | "shiftId" | "serviceStatus" | "settlementStatus" | "balanceDue">,
  tab: Ticket["status"],
  lookup: ShiftLookup,
): boolean {
  if (ticket.status !== tab) return false;
  if (tab === "open") {
    // Completed write-offs deliberately retain the backend's legacy "open"
    // status so they never count as paid sales. They are terminal receivables,
    // not active tickets. Keep missing/contradictory and still-owed records
    // recoverable rather than inferring closure from a zero amount alone.
    return !(ticket.serviceStatus === "completed" &&
      ticket.settlementStatus === "written_off" && ticket.balanceDue === 0);
  }
  return lookup.status === "ready" &&
    lookup.shiftId !== null &&
    ticket.shiftId === lookup.shiftId;
}
