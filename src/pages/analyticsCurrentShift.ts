import type { Account, AnalyticsShiftReport, ShiftReport } from "../api/account";
import type { Ticket } from "../types/Ticket";

/** Default to the active business night, otherwise the most recently closed night. */
export function initialAnalyticsShift(
    openShift: ShiftReport | null,
    closedShifts: readonly AnalyticsShiftReport[],
): AnalyticsShiftReport | null {
    if (openShift) return openShift;
    return closedShifts.reduce<AnalyticsShiftReport | null>(
        (latest, shift) => !latest || shift.business_date > latest.business_date ? shift : latest,
        null,
    );
}

/** The Daily picker must be able to find the open night as well as archived nights. */
export function analyticsShiftOnDate(
    date: string,
    openShift: ShiftReport | null,
    closedShifts: readonly AnalyticsShiftReport[],
): AnalyticsShiftReport | null {
    if (openShift?.business_date === date) return openShift;
    return closedShifts.find((shift) => shift.business_date === date) ?? null;
}

/**
 * The API saves revenue and ticket-status totals on shift close.
 * While a shift is open, derive a read-only snapshot from the already loaded
 * tickets. Only paid tickets contribute to revenue/guests; cancelled tickets
 * count only toward the cancelled count. Open/unpaid tickets are excluded.
 */
export function liveAnalyticsShift(
    openShift: ShiftReport | null,
    tickets: readonly Ticket[],
): ShiftReport | null {
    if (!openShift || openShift.status !== "open") return openShift;
    const shiftTickets = tickets.filter((ticket) => ticket.shiftId === openShift.id);
    const paid = shiftTickets.filter((ticket) => ticket.status === "paid");
    const cancelledCount = shiftTickets.filter((ticket) => ticket.status === "cancelled" && ticket.combinedIntoTicketId == null).length;
    let paidTotal = 0;
    let cashTotal = 0;
    let cardTotal = 0;
    let otherTotal = 0;
    let coverTotal = 0;
    let guestCount = 0;
    // The merged backend records multiple tenders per ticket. A returned
    // customer can have an open ticket WITH earlier payments already collected.
    // Count each non-voided actual payment, never the entire ticket total again.
    for (const ticket of tickets) {
        if (ticket.status === "cancelled") continue;
        const recorded = ticket.payments;
        const activePayments = recorded?.filter(payment => payment.voided_at == null);
        if (recorded !== undefined) {
            for (const payment of activePayments ?? []) {
                // Null means no collecting shift. Only legacy undefined uses service ownership.
                const collectionShiftId = payment.collection_shift_id === undefined ? ticket.shiftId : payment.collection_shift_id;
                if (collectionShiftId !== openShift.id) continue;
                paidTotal += payment.amount;
                if (payment.type === "cash") cashTotal += payment.amount;
                else if (payment.type === "card") cardTotal += payment.amount;
                else otherTotal += payment.amount;
            }
        } else if (ticket.shiftId === openShift.id && ticket.status === "paid") {
            // Historic or fixture records without an expanded payment ledger.
            const total = ticket.items.reduce((sum, item) => sum + item.subtotal, 0);
            paidTotal += total;
            const method = ticket.payment?.type ?? "other";
            if (method === "cash") cashTotal += total;
            else if (method === "card") cardTotal += total;
            else otherTotal += total;
        }
    }
    // Match server shift-close semantics: waived customers still attended,
    // returning customers are NOT new arrivals, and covers are net of waivers.
    for (const ticket of paid) {
        guestCount += (ticket.guestCount ?? ticket.items.find(item => item.type === "cover")?.quantity ?? 0) -
            (ticket.returningGuestCount ?? 0);
        coverTotal += ticket.items.find(item => item.type === "cover")?.subtotal ?? 0;
    }
    return {
        ...openShift,
        paid_total: paidTotal,
        cash_total: cashTotal,
        card_total: cardTotal,
        other_total: otherTotal,
        cover_total: coverTotal,
        guest_count: guestCount,
        paid_count: paid.length,
        cancelled_count: cancelledCount,
    };
}

export type OnDuty = { id: number; name: string; role: Account["role"] | null };

/** Compute who is actively clocked in using shift punches, without guessing roles. */
export function clockedInTeam(shift: ShiftReport, members: readonly Account[] | null): OnDuty[] {
    const roles = new Map<number, Account["role"]>(
        members?.map((member): [number, Account["role"]] => [member.id, member.role]) ?? [],
    );
    const onDuty = new Map<number, OnDuty>();
    for (const punch of shift.punches) {
        if (punch.clock_out !== null) {
            onDuty.delete(punch.user_id);
            continue;
        }
        onDuty.set(punch.user_id, {
            id: punch.user_id,
            name: punch.name,
            role: roles.get(punch.user_id) ?? null,
        });
    }
    return [...onDuty.values()].sort((a, b) =>
        (a.role === "manager" ? 0 : a.role === "staff" ? 1 : 2) -
        (b.role === "manager" ? 0 : b.role === "staff" ? 1 : 2) ||
        a.name.localeCompare(b.name),
    );
}



// Display-only: follow PaymentModal's balance → billed less paid precedence.
// Never turn incomplete/malformed payment data into an unpaid zero.
export function openTicketUnpaidAmount(ticket: Ticket): number | null {
    const yen = (value: unknown): value is number =>
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    if (ticket.balanceDue != null) return yen(ticket.balanceDue) ? ticket.balanceDue : null;
    const total = ticket.serverTotal ?? (
        ticket.items.every((item) => yen(item.subtotal))
            ? ticket.items.reduce((sum, item) => sum + item.subtotal, 0) : null
    );
    if (!yen(total)) return null;
    if (ticket.amountPaid != null && !yen(ticket.amountPaid)) return null;
    if (ticket.amountPaid == null && (
        ticket.settlementStatus === "partially_paid" ||
        ticket.payment != null || Boolean(ticket.payments?.length)
    )) return null;
    return Math.max(0, total - (ticket.amountPaid ?? 0));
}
