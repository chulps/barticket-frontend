import Dropdown from "../components/Select";
import { settlementLabel, unpaidReasonOptions, unpaidReasonLabel } from "../components/settlementLabels";
import { paymentMethodLabel } from "../components/paymentMethods";
import PaymentDateHistory from "../components/PaymentDateHistory";
import { useCallback, useEffect, useRef, useState } from "react";
import styled from "styled-components";
import { accountApi, type Account } from "../api/account";
import { ticketsApi, toTicket, type ApiTicket } from "../api/tickets";
import { ApiError, getToken } from "../api/client";
import PaymentModal from "../components/PaymentModal";
import { useI18n } from "../i18n";
import { useModal } from "../hooks/useModal";

const PAGE_SIZE = 50;
const STATUSES = ["outstanding", "partially_paid", "settled", "written_off"] as const;

export default function Receivables() {
    const { locale } = useI18n();
    const { openModal } = useModal();
    const ja = locale === "ja";
    const [items, setItems] = useState<ApiTicket[]>([]);
    const [account, setAccount] = useState<Account | null>(null);
    const [status, setStatus] = useState("unresolved");
    const [reason, setReason] = useState("");
    const [offset, setOffset] = useState(0);
    const [total, setTotal] = useState(0);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [now] = useState(() => Date.now() / 1000);
    const requestGeneration = useRef({ generation: 0, scope: "" });
    const errorMessage = error === "receivables_load_failed"
        ? (ja ? "未払い伝票を読み込めませんでした。" : "Could not load unpaid tickets.") : error;

    const refresh = useCallback(async () => {
        const request = ++requestGeneration.current.generation;
        const token = getToken();
        const isCurrent = () => request === requestGeneration.current.generation && token === getToken();
        setLoading(true);
        setError("");
        const scope = JSON.stringify([token, offset, reason, status]);
        if (!token || requestGeneration.current.scope !== scope) {
            setItems([]);
            setTotal(0);
        }
        requestGeneration.current.scope = scope;
        if (!token) { setLoading(false); return; }
        try {
            const query = new URLSearchParams({ offset: String(offset), limit: String(PAGE_SIZE) });
            if (status === "unresolved") {
                query.append("settlement_status", "outstanding");
                query.append("settlement_status", "partially_paid");
            } else {
                if (status !== "all") query.set("settlement_status", status);
            }
            if (reason) query.set("reason", reason);
            const result = await ticketsApi.receivables(`?${query.toString()}`);
            if (!isCurrent()) return;
            setItems(result.items);
            setTotal(result.total);
        } catch (err) {
            if (isCurrent()) setError(err instanceof Error ? err.message : "receivables_load_failed");
        } finally { if (isCurrent()) setLoading(false); }
    }, [offset, reason, status]);

    useEffect(() => {
        const requests = requestGeneration.current;
        const initial = window.setTimeout(() => void refresh(), 0);
        const onRefresh = () => { void refresh(); };
        window.addEventListener("barticket-receivables-updated", onRefresh);
        window.addEventListener("focus", onRefresh);
        window.addEventListener("online", onRefresh);
        window.addEventListener("barticket-push", onRefresh);
        window.addEventListener("barticket-auth", onRefresh);
        return () => {
            requests.generation++;
            window.clearTimeout(initial);
            window.removeEventListener("barticket-receivables-updated", onRefresh);
            window.removeEventListener("focus", onRefresh);
            window.removeEventListener("online", onRefresh);
            window.removeEventListener("barticket-push", onRefresh);
            window.removeEventListener("barticket-auth", onRefresh);
        };
    }, [refresh]);
    // Filters and translated labels do not change the viewer's identity.
    useEffect(() => {
        let active = true;
        let generation = 0;
        const loadAccount = async () => {
            const request = ++generation;
            const token = getToken();
            setAccount(null);
            if (!token) return;
            try {
                const value = await accountApi.me();
                if (active && request === generation && token === getToken()) setAccount(value);
            } catch { /* Permission-sensitive controls remain unavailable. */ }
        };
        void loadAccount();
        window.addEventListener("focus", loadAccount);
        window.addEventListener("barticket-auth", loadAccount);
        window.addEventListener("barticket-users-updated", loadAccount);
        return () => {
            active = false;
            generation++;
            window.removeEventListener("focus", loadAccount);
            window.removeEventListener("barticket-auth", loadAccount);
            window.removeEventListener("barticket-users-updated", loadAccount);
        };
    }, []);

    const reload = () => { window.dispatchEvent(new Event("barticket-receivables-updated")); };
    const yen = (value: number) => "¥" + value.toLocaleString("ja-JP");
    const reasonOptions = unpaidReasonOptions(ja);

    return <Page>
        <h1>{ja ? "未払い・繰越伝票" : "Outstanding / unpaid tickets"}</h1>
        <p>{ja
            ? "サービス営業日、実際の回収額、残高を分けて表示します。後日の支払いは元のシフトや来店人数を変更しません。"
            : "Service date, actual collections, and remaining balance are shown separately. Later payments do not change the original shift or attendance."}</p>
        <p>{ja ? "未払い伝票はここで管理します。残高を全額回収するか、管理者が理由を記録して免除すると完了します。"
            : "To close an unpaid check, collect the full remaining balance or have a manager write it off with a reason. Completed checks remain in the history filters."}</p>
        <FilterRow aria-label={ja ? "未払い伝票の絞り込み" : "Filter receivables"}>
            <label>{ja ? "状態" : "Status"}
                <Dropdown aria-label={ja ? "状態" : "Status"} value={status} onChange={event => { setStatus(event.target.value); setOffset(0); }}>
                    <option value="unresolved">{ja ? "未回収・一部回収" : "Needs collection (unpaid or partial)"}</option>
                    <option value="all">{ja ? "すべて" : "All receivables"}</option>
                    {STATUSES.map(value => <option key={value} value={value}>{settlementLabel(value, ja)}</option>)}
                </Dropdown>
            </label>
            <label>{ja ? "理由" : "Reason"}
                <Dropdown aria-label={ja ? "理由" : "Reason"} value={reason} onChange={event => { setReason(event.target.value); setOffset(0); }}>
                    <option value="">{ja ? "すべて" : "All reasons"}</option>
                    {reasonOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Dropdown>
            </label>
            <button type="button" className="hollow secondary" onClick={reload} disabled={loading}>{ja ? "更新" : "Refresh"}</button>
        </FilterRow>
        {loading ? <p role="status">{ja ? "未払い伝票を読み込み中…" : "Loading receivables…"}</p> : null}
        {error ? <div role="alert"><p>{errorMessage}</p><button type="button" onClick={reload}>{ja ? "再試行" : "Retry"}</button></div> : null}
        {!loading && !error ? <ResultsCount role="status">{ja ? `該当 ${total} 件` : `${total} receivable${total === 1 ? "" : "s"}`}</ResultsCount> : null}
        {!loading && !error && items.length === 0 ? <EmptyState role="status">
            <strong>{ja ? "該当する伝票はありません" : "No receivables match these filters."}</strong>
            <span>{ja ? "状態や理由の条件を確認してください。" : "Try a different status or reason filter."}</span>
            {status !== "unresolved" || reason ? <button type="button" className="small hollow secondary"
                onClick={() => { setStatus("unresolved"); setReason(""); setOffset(0); }}>
                {ja ? "未回収の表示に戻す" : "Show unpaid balances"}
            </button> : null}
        </EmptyState> : null}
        <List>
            {items.map(ticket => {
                const converted = toTicket(ticket);
                const isUnresolved = ticket.settlement_status === "outstanding" || ticket.settlement_status === "partially_paid";
                const ageDays = ticket.deferred_at ? Math.max(0, Math.floor((now - ticket.deferred_at) / 86400)) : null;
                return <ReceivableCard key={ticket.id}>
                    <header><div><h2>{ticket.name || `#${ticket.id}`} · #{ticket.id}</h2>
                        <p>{ja ? "サービス営業日" : "Service date"}: {ticket.service_business_date ?? "—"}
                            {ageDays !== null ? ` · ${ja ? "経過" : "Age"}: ${ageDays} ${ja ? "日" : "days"}` : ""}
                            {ticket.follow_up_date ? ` · ${ja ? "フォロー" : "Follow-up"}: ${ticket.follow_up_date}` : ""}</p>
                    </div><StatusBadge>{settlementLabel(ticket.settlement_status ?? "outstanding", ja)}</StatusBadge></header>
                    <dl>
                        <dt>{ja ? "請求額" : "Billed"}</dt><dd>{yen(ticket.total)}</dd>
                        <dt>{ja ? "回収済み" : "Collected"}</dt><dd>{yen(ticket.amount_paid ?? 0)}</dd>
                        <dt><strong>{ja ? "残高" : "Balance due"}</strong></dt><dd><strong>{yen(ticket.balance_due ?? 0)}</strong></dd>
                        <dt>{ja ? "理由" : "Reason"}</dt><dd>{unpaidReasonLabel(ticket.unpaid_reason, ja)}</dd>
                        {ticket.unpaid_note ? <><dt>{ja ? "スタッフメモ" : "Staff note"}</dt><dd>{ticket.unpaid_note}</dd></> : null}
                        {ticket.deferred_by ? <><dt>{ja ? "記録者" : "Recorded by"}</dt><dd>{ticket.deferred_by}</dd></> : null}
                    </dl>
                    <details><summary>{ja ? "品目・回収履歴・監査記録" : "Items, collection history, and audit trail"}</summary>
                        <ul>{converted.items.map((item, index) => <li key={`${item.id}-${index}`}>{item.name} × {item.quantity} — {yen(item.subtotal)}</li>)}</ul>
                        <PaymentDateHistory ticket={converted} canCorrect={account?.role === "manager"} />
                        <ul>{(ticket.payments ?? []).map(payment => <li key={payment.id ?? `${payment.paid_at}-${payment.amount}`}>
                            {paymentMethodLabel(payment.type, locale === "ja" ? "ja" : "en")} · {yen(payment.amount)} · {payment.collection_business_date ?? "—"} · {payment.collected_by ?? "—"}
                            {payment.voided_at ? ` · ${ja ? "取消" : "Voided"} (${payment.void_reason ?? ""}; ${ja ? "返金ではありません" : "not a processor refund"})` : ""}
                            {account?.role === "manager" && payment.id && !payment.voided_at ? <VoidPaymentForm ticketId={ticket.id} paymentId={payment.id} locale={locale} onSaved={reload} /> : null}
                        </li>)}</ul>
                        {(ticket.write_offs ?? []).map((row, index) => <p key={index}>{ja ? "免除" : "Write-off"}: {yen(row.amount)} · {row.reason} · {row.written_off_by}</p>)}
                        {(ticket.receivable_history ?? []).map((row, index) => <p key={index}>{row.type} · {row.actor} · {new Date(row.created_at * 1000).toLocaleString(ja ? "ja-JP" : "en-US", { timeZone: "Asia/Tokyo" })} · {ja ? "残高" : "balance"} {yen(row.balance_after)}{row.reason ? ` · ${row.reason}` : ""}</p>)}
                    </details>
                    <ActionRow>
                        {isUnresolved ? <button type="button" onClick={() => openModal({
                            title: ja ? "後日の支払いを記録" : "Record later payment",
                            maxWidth: "560px",
                            content: <PaymentModal ticket={converted} canConfirmCollectionDate={account?.role === "manager"} onConfirm={async (method, amount, key, collection) => {
                                if (!key) throw new Error("A retry-safe collection key is missing.");
                                const saved = await ticketsApi.pay(ticket.id, method, amount, key, collection);
                                window.dispatchEvent(new Event("barticket-receivables-updated"));
                                return toTicket(saved);
                            }} />,
                        })}>{ja ? "支払いを記録" : "Record payment"}</button> : null}
                        {account?.role === "manager" && isUnresolved ? <WriteOffForm ticket={ticket} locale={locale} onSaved={reload} /> : null}
                    </ActionRow>
                </ReceivableCard>;
            })}
        </List>
        {total > PAGE_SIZE ? <ActionRow aria-label={ja ? "ページ移動" : "Pagination"}>
            <button type="button" disabled={offset <= 0 || loading} onClick={() => setOffset(value => Math.max(0, value - PAGE_SIZE))}>{ja ? "前へ" : "Previous"}</button>
            <span>{offset + 1}–{Math.min(offset + PAGE_SIZE, total)} / {total}</span>
            <button type="button" disabled={offset + PAGE_SIZE >= total || loading} onClick={() => setOffset(value => value + PAGE_SIZE)}>{ja ? "次へ" : "Next"}</button>
        </ActionRow> : null}
    </Page>;
}

type WriteOffAttempt = { amount: string; reason: string; key: string };

function WriteOffForm({ ticket, locale, onSaved }: { ticket: ApiTicket; locale: string; onSaved: () => void }) {
    const ja = locale === "ja";
    const { openModal } = useModal();
    const [attempt, setAttempt] = useState<WriteOffAttempt | null>(null);
    return <button type="button" className="hollow danger" onClick={() => openModal({
        title: ja ? "未回収残高を免除" : "Write off unpaid balance",
        maxWidth: "520px",
        content: <WriteOffDialog ticket={ticket} locale={locale} onSaved={() => { setAttempt(null); onSaved(); }} attempt={attempt} onAttempt={setAttempt} />,
    })}>{ja ? "免除（管理者）" : "Write off (manager)"}</button>;
}

function WriteOffDialog({ ticket, locale, onSaved, attempt, onAttempt }: { ticket: ApiTicket; locale: string; onSaved: () => void; attempt: WriteOffAttempt | null; onAttempt: (attempt: WriteOffAttempt) => void }) {
    const ja = locale === "ja";
    const { forceCloseModal, registerCloseGuard } = useModal();
    const inFlight = useRef(false);
    const [idempotencyKey] = useState(() => attempt?.key ?? crypto.randomUUID());
    const [amount, setAmount] = useState(attempt?.amount ?? String(ticket.balance_due ?? 0));
    const [reason, setReason] = useState(attempt?.reason ?? "");
    const [working, setWorking] = useState(false);
    const [error, setError] = useState("");
    const [attempted, setAttempted] = useState(attempt !== null);
    useEffect(() => {
        registerCloseGuard(() => !inFlight.current);
        return () => registerCloseGuard(null);
    }, [registerCloseGuard]);
    const due = ticket.balance_due ?? 0;
    return <form onSubmit={async event => {
                event.preventDefault();
                const parsed = Number(amount);
                if (inFlight.current || !Number.isSafeInteger(parsed) || parsed < 1 || (!attempted && parsed > due) || !reason.trim()) return;
                inFlight.current = true;
                onAttempt({ amount, reason: reason.trim(), key: idempotencyKey });
                setAttempted(true); setWorking(true); setError("");
                try {
                    await ticketsApi.writeOff(ticket.id, { amount: parsed, reason: reason.trim() }, idempotencyKey);
                    onSaved(); forceCloseModal();
                } catch (err) { setError(err instanceof ApiError ? err.message : (ja ? "結果が不明です。再送信せず伝票を確認してください。" : "Outcome unknown. Verify the ticket before any retry.")); }
                finally { inFlight.current = false; setWorking(false); }
            }} style={{ display: "grid", gap: "var(--space-2)", padding: "var(--space-2)" }}>
                <p>{ja ? "これはPOSの監査記録で、カード返金は行いません。" : "This is an audited POS write-off; it does not refund a card payment."}</p>
                <label>{ja ? "免除額" : "Amount"}<input type="number" min={1} max={due} value={amount} onChange={event => setAmount(event.target.value)} disabled={working || attempted} /></label>
                <label>{ja ? "理由" : "Reason"}<textarea required maxLength={255} value={reason} onChange={event => setReason(event.target.value)} disabled={working || attempted} /></label>
                {error ? <p role="alert">{error}</p> : null}
                <button type="submit" className="danger" disabled={working}>{working ? (ja ? "保存中…" : "Saving…") : attempted
                    ? (ja ? "同じ記録を安全に再確認" : "Safely retry same write-off")
                    : (ja ? "免除を記録" : "Record write-off")}</button>
            </form>;
}

function VoidPaymentForm({ ticketId, paymentId, locale, onSaved }: { ticketId: number; paymentId: number; locale: string; onSaved: () => void }) {
    const ja = locale === "ja";
    const [reason, setReason] = useState("");
    const [working, setWorking] = useState(false);
    const [message, setMessage] = useState("");
    const submit = async () => {
        if (working || !reason.trim()) return;
        if (!window.confirm(ja ? "記録だけを取り消します。決済事業者への返金は行いません。続行しますか？" : "This only voids the POS record. It does not refund the processor. Continue?")) return;
        setWorking(true); setMessage("");
        try { await ticketsApi.voidPayment(ticketId, paymentId, reason.trim()); onSaved(); }
        catch (error) { setMessage(error instanceof ApiError ? error.message : (ja ? "結果が不明です。支払い履歴を更新してください。" : "Outcome unknown. Refresh payment history before acting again.")); }
        finally { setWorking(false); }
    };
    return <span style={{ display: "inline-flex", flexWrap: "wrap", gap: "var(--space-1)" }}>
        <input aria-label={ja ? "取消理由" : "Void reason"} maxLength={255} value={reason} onChange={event => setReason(event.target.value)} placeholder={ja ? "取消理由" : "Correction reason"} />
        <button type="button" className="small hollow danger" disabled={working || !reason.trim()} onClick={() => void submit()}>{ja ? "取消記録" : "Void record"}</button>
        {message ? <small role="alert">{message}</small> : null}
    </span>;
}

const Page = styled.main`
    width:100%; max-width:1000px; min-width:0; box-sizing:border-box; margin:0 auto; padding:var(--space-2);
    h1{font-size:var(--font-size-h3);overflow-wrap:anywhere;}
    @media(min-width:600px){padding:var(--space-3);}
`;
const FilterRow = styled.div`display:grid; grid-template-columns:minmax(0,1fr); align-items:end; gap:var(--space-1); margin-block:var(--space-2); label{display:grid; gap:var(--space-1); min-width:0;} select{width:100%;} button{width:100%;} @media(min-width:600px){grid-template-columns:repeat(3,minmax(0,1fr)); button{width:auto;}}`;
const ResultsCount = styled.p`color:var(--neutral-300); font-family:var(--font-family-data); margin:0 0 var(--space-1);`;
const EmptyState = styled.section`display:flex;flex-direction:column;align-items:flex-start;gap:var(--space-1);padding:var(--space-2);background:var(--neutral-900);border-radius:12px;color:var(--neutral-300);strong{color:var(--neutral-100);}button{width:auto;}`;
const StatusBadge = styled.strong`display:inline-flex;padding:.25rem .7rem;border-radius:999px;background:var(--neutral-800);color:var(--neutral-100);font-size:var(--font-size-small);`;
const List = styled.section`display:grid; gap:var(--space-2);`;
const ReceivableCard = styled.article`border:1px solid var(--neutral-700); border-radius:var(--space-2); padding:var(--space-2); display:grid; gap:var(--space-2); overflow-wrap:anywhere; header{display:flex; justify-content:space-between; gap:var(--space-2); flex-wrap:wrap;} h2{font-size:var(--font-size-h4); margin:0;} p{margin:var(--space-1) 0;} dl{display:grid; grid-template-columns:minmax(0, 1fr) minmax(0, 1.4fr); gap:var(--space-1); margin:0;} dt,dd{margin:0;} dd{text-align:right;} details{min-width:0;} summary{cursor:pointer;} ul{padding-left:1.25rem;}`;
const ActionRow = styled.div`display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-1);`;

