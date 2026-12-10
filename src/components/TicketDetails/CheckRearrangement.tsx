import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import styled from "styled-components";
import Dropdown from "../Select";
import { ApiError } from "../../api/client";
import { useModal } from "../../hooks/useModal";
import { useI18n } from "../../i18n";
import type { CheckChange, Ticket } from "../../types/Ticket";

export type RearrangeCheck = (id: number, change: CheckChange, key: string) => Promise<Ticket>;

const eligible = (ticket: Ticket) =>
    ticket.canRearrangeChecks === true && typeof ticket.checkRevision === "string" && ticket.checkRevision.length > 0 &&
    ticket.status === "open" && ticket.serviceStatus !== "completed" && !ticket.payment &&
    !(ticket.amountPaid && ticket.amountPaid > 0) && Number.isSafeInteger(ticket.id) && ticket.id > 0;

const normalLines = (ticket: Ticket) => ticket.items.filter(line =>
    line.type === "menu" && !line.staff_drink && !line.staff_id && Number.isSafeInteger(line.id) && line.id > 0 &&
    Number.isSafeInteger(line.quantity) && line.quantity > 0,
);

export function CheckRearrangement({ ticket, tickets, rearrange }: {
    ticket: Ticket;
    tickets: Ticket[];
    rearrange: RearrangeCheck;
}) {
    const { locale } = useI18n();
    const { openModal } = useModal();
    const ja = locale === "ja";
    if (!eligible(ticket)) return null;
    const choices = tickets.filter(row => row.id !== ticket.id && eligible(row) &&
        ticket.shiftId !== null && row.shiftId === ticket.shiftId &&
        Boolean(ticket.serviceBusinessDate) && row.serviceBusinessDate === ticket.serviceBusinessDate &&
        row.coverChargePerPerson === ticket.coverChargePerPerson &&
        (!ticket.returningFromTicketId || !row.returningFromTicketId || ticket.returningFromTicketId === row.returningFromTicketId));
    const actions = [
        { kind: "split" as const, enabled: (normalLines(ticket).length > 0 || (ticket.guestCount ?? 0) > 1), label: ja ? "伝票を分ける" : "Split check" },
        { kind: "combine" as const, enabled: choices.length > 0, label: ja ? "伝票をまとめる" : "Combine checks" },
    ];
    if (!actions.some(action => action.enabled)) return null;
    return <Actions aria-label={ja ? "伝票の整理" : "Manage checks"}>
        {actions.filter(action => action.enabled).map(({ kind, label }) =>
            <button type="button" className="hollow secondary" key={kind} onClick={() => openModal({
                title: label,
                maxWidth: "480px",
                content: <CheckForm kind={kind} ticket={ticket} choices={choices} rearrange={rearrange} />,
            })}>{label}</button>)}
    </Actions>;
}

function CheckForm({ kind, ticket, choices, rearrange }: {
    kind: CheckChange["kind"];
    ticket: Ticket;
    choices: Ticket[];
    rearrange: RearrangeCheck;
}) {
    const { locale } = useI18n();
    const { closeModal, forceCloseModal, registerCloseGuard } = useModal();
    const ja = locale === "ja";
    const split = kind === "split";
    const lines = normalLines(ticket);
    const [quantities, setQuantities] = useState<Record<number, string>>({});
    const [guests, setGuests] = useState("0");
    const [waived, setWaived] = useState("0");
    const [returning, setReturning] = useState("0");
    const [sourceId, setSourceId] = useState("");
    const chooserId = useId();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [uncertain, setUncertain] = useState(false);
    const [stale, setStale] = useState(false);
    const pending = useRef(false);
    const attempt = useRef<{ signature: string; key: string } | null>(null);

    useEffect(() => {
        registerCloseGuard(() => !pending.current);
        return () => registerCloseGuard(null);
    }, [registerCloseGuard]);

    const source = choices.find(row => String(row.id) === sourceId);
    const parts = lines.map(line => ({ item_id: line.id, quantity: Number(quantities[line.id] ?? 0) }));
    const count = Number(guests);
    const waivedCount = Number(waived);
    const returnCount = Number(returning);
    const totalGuests = ticket.guestCount ?? 0;
    const totalWaived = ticket.waivedCoverCount ?? 0;
    const totalReturning = ticket.returningGuestCount ?? 0;
    const validCount = (n: number, max: number) => Number.isSafeInteger(n) && n >= 0 && n <= max;
    const allocationValid = validCount(count, totalGuests) && validCount(waivedCount, totalWaived) &&
        validCount(returnCount, totalReturning) && waivedCount + returnCount <= count &&
        totalWaived + totalReturning - waivedCount - returnCount <= totalGuests - count;
    const hasRemainder = totalGuests - count > 0 || lines.some((line, index) => line.quantity > parts[index].quantity) ||
        ticket.items.some(line => line.type === "menu" && (line.staff_drink || line.staff_id));
    const validSplit = (count > 0 || parts.some(part => part.quantity > 0)) &&
        parts.every((part, index) => validCount(part.quantity, lines[index].quantity)) && allocationValid && hasRemainder;
    const movedSubtotal = parts.reduce((sum, part, index) => sum + part.quantity * lines[index].unit_price, 0);
    const newTotal = validSplit && typeof ticket.serverTotal === "number" && typeof ticket.coverChargePerPerson === "number"
        ? movedSubtotal + (count - waivedCount - returnCount) * ticket.coverChargePerPerson
        : null;
    const combinedTotal = source && typeof ticket.serverTotal === "number" && typeof source.serverTotal === "number"
        ? ticket.serverTotal + source.serverTotal : null;
    const format = (amount: number) => `¥${amount.toLocaleString()}`;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (pending.current || stale || ticket.checkRevision === undefined) return;
        let change: CheckChange;
        if (split) {
            if (!validSplit) return;
            change = { kind: "split", body: { items: parts.filter(part => part.quantity > 0),
                guest_count: count, waived_cover_count: waivedCount, returning_guest_count: returnCount,
                expected_revision: ticket.checkRevision } };
        } else {
            if (!source || source.checkRevision === undefined) return;
            change = { kind: "combine", body: { source_ticket_id: source.id,
                expected_revision: ticket.checkRevision, source_expected_revision: source.checkRevision } };
        }
        const signature = JSON.stringify(change);
        if (attempt.current?.signature !== signature) attempt.current = { signature, key: crypto.randomUUID() };
        pending.current = true;
        setBusy(true);
        setError("");
        try {
            await rearrange(ticket.id, change, attempt.current.key);
            forceCloseModal();
        } catch (failure) {
            const unconfirmed = !(failure instanceof ApiError) || failure.status >= 500;
            setUncertain(unconfirmed);
            setStale(failure instanceof ApiError && failure.status === 409);
            setError(unconfirmed
                ? (ja ? "結果を確認できません。同じ内容で再試行するか、伝票を確認してください。" : "Couldn’t confirm the result. Retry the same change or check the tickets.")
                : failure.status === 409
                    ? (ja ? "伝票が変更されました。内容を確認して開き直してください。" : "A check changed. Review the latest tickets and reopen this dialog.")
                    : (ja ? "伝票を変更できませんでした。入力内容を確認してください。" : "Couldn’t update the checks. Review your selections."));
        } finally {
            pending.current = false;
            setBusy(false);
        }
    };

    const quantity = (label: string, value: string, max: number, update: (value: string) => void, key?: number) =>
        <Quantity key={key ?? label}>{label}
            <input type="number" min={0} max={max} step={1} inputMode="numeric"
                value={value} onChange={event => update(event.target.value)} />
        </Quantity>;

    return <Form onSubmit={submit}>
        <fieldset disabled={busy || uncertain || stale}>
            {split ? <>
                <legend>{ja ? "新しい伝票に移す内容" : "Move to a new check"}</legend>
                <p>{ja ? "スタッフドリンクは元の伝票に残ります。" : "Staff drinks stay on the original check."}</p>
                {lines.map(line => {
                    const duplicates = lines.filter(other => other.name === line.name && other.unit_price === line.unit_price);
                    const suffix = duplicates.length > 1 ? ` · ${ja ? "明細" : "Line"} ${duplicates.indexOf(line) + 1}` : "";
                    return quantity(`${line.name} · ${format(line.unit_price)}${suffix}`, quantities[line.id] ?? "0", line.quantity,
                        value => setQuantities(current => ({ ...current, [line.id]: value })), line.id);
                })}
                {totalGuests > 0 && quantity(ja ? "移す人数" : "Guests to move", guests, totalGuests, setGuests)}
                {totalWaived > 0 && quantity(ja ? "移すカバー免除人数" : "Waived covers to move", waived, totalWaived, setWaived)}
                {totalReturning > 0 && quantity(ja ? "移す再来店人数" : "Returning guests to move", returning, totalReturning, setReturning)}
                {!allocationValid && <p>{ja ? "両方の伝票で、免除・再来店人数は来店人数以下にしてください。" : "Each check needs enough guests for its waived covers and returning guests."}</p>}
                {allocationValid && !hasRemainder && <p>{ja ? "元の伝票にも商品または来店人数を残してください。" : "Leave items or guests on the original check."}</p>}
                {newTotal !== null && ticket.serverTotal !== undefined ? <>
                    <p>{ja ? "新しい伝票（予定額）" : "New check estimate"}: <strong>{format(newTotal)}</strong></p>
                    <p>{ja ? "元の伝票（予定額）" : "Original check estimate"}: <strong>{format(ticket.serverTotal - newTotal)}</strong></p>
                </> : <p>{ja ? "移す商品小計（カバー料金を除く）" : "Moved item subtotal (before cover)"}: <strong>{format(movedSubtotal)}</strong></p>}
            </> : <>
                <legend>{ja ? "この伝票にまとめる" : "Combine into this check"}</legend>
                <div>
                    <label id={`${chooserId}-label`} htmlFor={chooserId}>{ja ? "移す伝票" : "Check to move"}</label>
                    <Dropdown id={chooserId} aria-labelledby={`${chooserId}-label`} value={sourceId}
                        onChange={event => setSourceId(event.target.value)} disabled={busy || uncertain || stale}>
                        <option value="">{ja ? "伝票を選択" : "Choose a check"}</option>
                        {choices.map(choice => <option key={choice.id} value={choice.id}>
                            {choice.name} (#{choice.id}){choice.serverTotal === undefined ? "" : ` · ${format(choice.serverTotal)}`}
                        </option>)}
                    </Dropdown>
                </div>
                {source && <p>{ja ? "まとめた伝票：" : "Keep check: "}{ticket.name} (#{ticket.id}).</p>}
                {combinedTotal !== null && <p>{ja ? "まとめた伝票（予定額）" : "Combined check estimate"}: <strong>{format(combinedTotal)}</strong></p>}
            </>}
        </fieldset>
        <p>{ja ? "合計額は保存後に更新されます。支払いは行われません。" : "Review the updated totals after saving. No payment is taken."}</p>
        {error && <p role="alert">{error}</p>}
        <Actions>
            <button className="hollow secondary" type="button" disabled={busy} onClick={closeModal}>{ja ? "戻る" : "Back"}</button>
            <button type="submit" disabled={busy || stale || (split ? !validSplit : !source)}>
                {busy ? (ja ? "保存中…" : "Saving…") : uncertain ? (ja ? "同じ内容で再試行" : "Retry same change") :
                    split ? (ja ? "新しい伝票を作る" : "Create new check") : (ja ? "伝票をまとめる" : "Combine checks")}
            </button>
        </Actions>
    </Form>;
}

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
    button { flex: 1 1 auto; min-height: 44px; }
`;

const Form = styled.form`
    display: grid;
    gap: var(--space-2);
    min-width: 0;
    padding: var(--space-2);
    fieldset { display: grid; gap: var(--space-1); min-width: 0; margin: 0; padding: 0; border: 0; }
    legend { margin-bottom: var(--space-1); }
    p { margin: 0; overflow-wrap: anywhere; }
    [data-select-trigger] { margin-top: var(--space-1); }
`;

const Quantity = styled.label`
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(68px, 6em);
    align-items: center;
    gap: var(--space-1);
    overflow-wrap: anywhere;
    input { width: 100%; min-width: 0; min-height: 44px; }
`;
