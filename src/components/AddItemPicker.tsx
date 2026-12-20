import type { StaffDrinkRecipient } from "../types/Ticket";
import { useEffect, useMemo, useRef, useState } from "react";
import styled from "styled-components";
import type { MenuData, MenuItem, Prices } from "../types/Menu";
import type { Ticket } from "../types/Ticket";
import { topSellingDrinks } from "./topDrinks";
import SearchBar from "./MenuSearchBar";
import AddStaffDrink from "./AddStaffDrink";
import { useModal } from "../hooks/useModal";
import { menuHaystack, menuLabel, useI18n } from "../i18n";
import { addSelection, changeSelectionQuantity, isCustomCocktail, parseCustomDrinkPrice, type CustomDrinkPrice, type SelectedDrink } from "./quickEntry";
import { notifyMutation } from "../utils/mutationFeedback";

type AddItemPickerProps = {
    guestShiftId: number | null;
    canRegisterGuestBartender: boolean;
    menu: MenuData;
    tickets: Ticket[];
    onAddStaffDrink: (staffId: StaffDrinkRecipient, menuItemId: number | null, priceKey: string, quantity: number, details?: { name: string; staffName: string; price: number }) => Promise<boolean>;
    onAddItem: (item: MenuItem, priceKey: keyof Prices, quantity: number, custom?: CustomDrinkPrice) => Promise<boolean>;
};

export default function AddItemPicker({ menu, tickets, onAddItem, onAddStaffDrink, guestShiftId, canRegisterGuestBartender }: AddItemPickerProps) {
    const { t, locale } = useI18n();
    const { closeModal, forceCloseModal, registerCloseGuard } = useModal();
    const [search, setSearch] = useState("");
    const [showStaffDrink, setShowStaffDrink] = useState(false);
    const [selectedItems, setSelectedItems] = useState<SelectedDrink[]>([]);
    const [pricing, setPricing] = useState<{ item: MenuItem; priceKey: keyof Prices; value: string }>();
    const [lockedAttempts, setLockedAttempts] = useState<Set<string>>(() => new Set());
    const priceInput = useRef<HTMLInputElement>(null);
    const submitting = useRef(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        registerCloseGuard(() => !submitting.current && ((!pricing && selectedItems.length === 0) || window.confirm(locale === "ja"
            ? "選択したドリンクを破棄しますか？再度追加する前に伝票をご確認ください。"
            : "Discard the selected drinks? Check the ticket before adding them again.")));
        return () => registerCloseGuard(null);
    }, [registerCloseGuard, selectedItems.length, pricing, locale]);

    const editingPrice = pricing !== undefined;
    useEffect(() => {
        if (editingPrice) {
            priceInput.current?.focus();
            priceInput.current?.select();
        }
    }, [editingPrice]);

    const handleSave = async () => {
        if (submitting.current || pricing || selectedItems.length === 0) return;
        submitting.current = true;
        setSaving(true);
        setError("");
        const failures: SelectedDrink[] = [];
        let confirmed = 0;
        // Each line is a separate existing API operation, not one atomic batch.
        for (const selection of selectedItems) {
            try {
                const saved = selection.custom
                    ? await onAddItem(selection.item, selection.priceKey, selection.quantity, selection.custom)
                    : await onAddItem(selection.item, selection.priceKey, selection.quantity);
                if (saved) confirmed++;
                else failures.push(selection);
            } catch {
                failures.push(selection);
            }
        }
        submitting.current = false;
        setSaving(false);
        if (failures.length === 0) {
            notifyMutation("success", locale === "ja"
                ? `${confirmed}種類の商品を伝票に追加しました`
                : `${confirmed} item type(s) added to ticket`);
            forceCloseModal();
            return;
        }
        setSelectedItems(failures);
        setLockedAttempts(new Set(failures.flatMap(({ custom }) => custom ? [custom.requestKey] : [])));
        const message = locale === "ja"
            ? `${confirmed}件を確認しました。${failures.length}件は未確認です。再操作する前に伝票をご確認ください。`
            : `${confirmed} confirmed; ${failures.length} unconfirmed. Check the ticket before trying again.`;
        setError(message);
        notifyMutation("error", message);
    };

    const groups = useMemo(() => {
        const term = search.trim().toLowerCase();
        const matches = menu.items.filter((item) =>
            !term || [
                item.name, item.brand, item.volume, item.category, item.subcategory,
                item.description, item.notes, item.tags?.join(" "),
            ].map(menuHaystack).filter(Boolean).some((field) => field.toLowerCase().includes(term)),
        );
        return matches.filter((item) => item.category !== "Cocktail Ingredients");
    }, [menu, search]);

    const topDrinks = useMemo(() => topSellingDrinks(tickets, menu.items), [tickets, menu]);
    const topIds = new Set(topDrinks.map((item) => item.id));

    const renderItem = (item: MenuItem) => {
        const unavailable = item.inStock === false;
        const customCocktail = isCustomCocktail(item.name);
        const options = (["standard", "15ml", "30ml"] as const)
            .filter((key) => item.prices?.[key] !== undefined);
        if (options.length === 0 && !unavailable) return null;
        return (
            <ItemRow key={item.id} $available={!unavailable}>
                <ItemName>{menuLabel(locale, item.name)}</ItemName>
                {unavailable ? <OutOfStock>{t("outOfStock")}</OutOfStock> : (
                    <PriceButtons>
                        {options.map((priceKey) => (
                            <PriceButton key={priceKey} type="button" className="small hollow"
                                disabled={saving || Boolean(pricing)}
                                aria-label={customCocktail
                                    ? (locale === "ja" ? `${menuLabel(locale, item.name)}の価格を設定` : `Set price for ${menuLabel(locale, item.name)}`)
                                    : locale === "ja"
                                    ? `${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`} · ¥${item.prices[priceKey]!.toLocaleString()} を追加`
                                    : `Add ${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`} · ¥${item.prices[priceKey]!.toLocaleString()}`}
                                onClick={() => {
                                    if (saving) return;
                                    if (customCocktail) {
                                        setPricing({ item, priceKey, value: String(item.prices[priceKey]) });
                                        return;
                                    }
                                    setSelectedItems((previous) => addSelection(previous, item, priceKey));
                                    setSearch("");
                                }}>
                                {priceKey === "standard" ? "" : priceKey + " · "}
                                {customCocktail ? (locale === "ja" ? "価格を設定" : "Set price") : `¥${item.prices[priceKey]!.toLocaleString()}`}
                            </PriceButton>
                        ))}
                    </PriceButtons>
                )}
            </ItemRow>
        );
    };

    return (
        <>
            <ModeSwitch>
                <button type="button" className={!showStaffDrink ? "selected" : ""} aria-pressed={!showStaffDrink}
                    disabled={saving} onClick={() => setShowStaffDrink(false)}>{locale === "ja" ? "メニュー" : "Menu"}</button>
                <button type="button" className={showStaffDrink ? "selected" : ""} aria-pressed={showStaffDrink}
                    disabled={saving || Boolean(pricing)} onClick={() => setShowStaffDrink(true)}>{locale === "ja" ? "スタッフドリンク" : "Staff Drink"}</button>
            </ModeSwitch>
            {showStaffDrink ? <AddStaffDrink key={guestShiftId ?? "no-guest-shift"} menu={menu}
                guestShiftId={guestShiftId} canRegisterGuestBartender={canRegisterGuestBartender} onAdd={(staffId, menuItemId, priceKey, quantity, details) => {
                return onAddStaffDrink(staffId, menuItemId, priceKey, quantity, details).then(confirmed => {
                    if (confirmed) {
                        notifyMutation("success", locale === "ja" ? "スタッフドリンクを追加しました" : "Staff drink added");
                        forceCloseModal();
                    }
                    return confirmed;
                });
            }} /> : <>
                <SearchBarContainer><SearchBar value={search} onChange={setSearch} /></SearchBarContainer>
                {pricing && (
                    <CustomPriceForm onSubmit={(event) => {
                        event.preventDefault();
                        const unitPrice = parseCustomDrinkPrice(pricing.value);
                        if (unitPrice === undefined || submitting.current) return;
                        const custom = { unitPrice, requestKey: crypto.randomUUID() };
                        setSelectedItems((current) => [...current, { item: pricing.item, priceKey: pricing.priceKey, quantity: 1, custom }]);
                        setPricing(undefined);
                    }}>
                        <label>{locale === "ja" ? "カスタムカクテルの単価（円）" : "Custom cocktail unit price (¥)"}
                            <input ref={priceInput} type="text" inputMode="numeric" value={pricing.value}
                                onChange={(event) => setPricing({ ...pricing, value: event.target.value })} />
                        </label>
                        <button type="button" onClick={() => setPricing(undefined)}>{t("cancel")}</button>
                        <button type="submit" disabled={parseCustomDrinkPrice(pricing.value) === undefined}>
                            {locale === "ja" ? "この価格で選択" : "Select at this price"}
                        </button>
                    </CustomPriceForm>
                )}
                {selectedItems.length > 0 && (
                    <SelectedItems aria-label={locale === "ja" ? "選択した商品" : "Selected drinks"}>
                        {selectedItems.map(({ item, priceKey, quantity, custom }) => (
                            <Selection key={custom?.requestKey ?? item.id + "-" + priceKey}>
                                <SelectionLabel>{menuLabel(locale, item.name)}{priceKey !== "standard" ? " · " + priceKey : ""}{custom ? ` · ¥${custom.unitPrice.toLocaleString()}` : ""}</SelectionLabel>
                                <QuantityButton type="button" aria-label={locale === "ja" ? `${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`}${custom ? ` ¥${custom.unitPrice}` : ""} の数量を減らす` : `Decrease quantity of ${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`}${custom ? ` ¥${custom.unitPrice}` : ""}`}
                                    disabled={saving || (custom ? lockedAttempts.has(custom.requestKey) : false)} onClick={() => setSelectedItems((current) => changeSelectionQuantity(current, item.id, priceKey, -1, custom?.requestKey))}>−</QuantityButton>
                                <span aria-label={locale === "ja" ? "数量" : "Quantity"}>{quantity}</span>
                                <QuantityButton type="button" aria-label={locale === "ja" ? `${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`}${custom ? ` ¥${custom.unitPrice}` : ""} の数量を増やす` : `Increase quantity of ${menuLabel(locale, item.name)}${priceKey === "standard" ? "" : ` ${priceKey}`}${custom ? ` ¥${custom.unitPrice}` : ""}`} disabled={saving || quantity >= 99 || (custom ? lockedAttempts.has(custom.requestKey) : false)}
                                    onClick={() => setSelectedItems((current) => changeSelectionQuantity(current, item.id, priceKey, 1, custom?.requestKey))}>+</QuantityButton>
                            </Selection>
                        ))}
                    </SelectedItems>
                )}
                <ItemList>
                    {!search.trim() && topDrinks.length > 0 && (
                        <section>
                            <SectionTitle>{locale === "ja" ? "人気のドリンク TOP 3 · 過去30日間" : "Top 3 drinks · Last 30 days"}</SectionTitle>
                            {topDrinks.map(renderItem)}
                        </section>
                    )}
                    <section>
                        <SectionTitle>{search.trim() ? (locale === "ja" ? "検索結果" : "Search results") : (locale === "ja" ? "すべての商品" : "All drinks")}</SectionTitle>
                        {groups.filter((item) => search.trim() || !topIds.has(item.id)).map(renderItem)}
                    </section>
                </ItemList>
                {error ? <BatchError role="alert">{error}</BatchError> : null}
                {selectedItems.length > 0 && (
                    <Footer>
                        <CancelButton type="button" disabled={saving} onClick={closeModal}>{t("cancel")}</CancelButton>
                        <SaveButton type="button" disabled={saving || Boolean(pricing)} onClick={() => void handleSave()}>
                            {saving ? (locale === "ja" ? "追加中…" : "Adding…")
                                : t("saveCount", { count: selectedItems.reduce((sum, item) => sum + item.quantity, 0) })}
                        </SaveButton>
                    </Footer>
                )}
            </>}
        </>
    );
}

const CustomPriceForm = styled.form`
    display: flex; flex-wrap: wrap; align-items: end; gap: var(--space-1);
    padding: var(--space-1) var(--space-2); flex-shrink: 0;
    label { flex: 1 1 12rem; }
    input { display: block; width: 100%; min-height: 44px; }
    button { width: auto; min-height: 44px; }
`;

const ItemList = styled.div`
    display: flex; flex-direction: column; gap: var(--space-2);
    min-height: 0; min-width: 0; flex: 1 1 0; overflow-y: auto;
    overscroll-behavior: contain;
    -webkit-overflow-scrolling: touch;
    scroll-padding-top: var(--space-2);
    /* The sticky Save footer must never cover a result after one or more
       selected items expand the summary on narrow/keyboard viewports. */
    scroll-padding-bottom: calc(112px + env(safe-area-inset-bottom, 0px));
    padding-bottom: calc(112px + env(safe-area-inset-bottom, 0px));
    box-sizing: border-box;
`;
const SectionTitle = styled.h4`
    /* Sticky category headings inside a short picker could overlay price
       buttons during scroll-into-view and block mouse/touch activation.
       Keep only the search input sticky; category labels stay in flow. */
    position: static;
    padding: var(--space-1) var(--space-2); margin: 0;
    background: var(--neutral-900); color: var(--neutral-300);
`;
const ItemRow = styled.div<{ $available: boolean }>`
    display: flex; align-items: center; width: 100%; gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-bottom: 1px solid var(--neutral-800);
    opacity: ${({ $available }) => $available ? 1 : 0.65};
`;
const ItemName = styled.p`font-weight: normal; flex: 1; min-width: 0; margin: 0;`;
const OutOfStock = styled.span`color: var(--danger-400); font-size: 12px; white-space: nowrap;`;
const PriceButtons = styled.div`display: flex; gap: var(--space-1); flex-wrap: wrap; justify-content: end;`;
const PriceButton = styled.button`width: auto; min-height: 44px; white-space: nowrap;`;
const SearchBarContainer = styled.div`
    position: sticky; top: 0; z-index: 5;
    padding: var(--space-1) var(--space-2);
    background: var(--neutral-900);
`;
const SelectedItems = styled.div`
    display: flex; flex-wrap: wrap; gap: var(--space-1);
    padding: var(--space-2); max-height: min(22dvh, 180px); overflow-y: auto;
    flex-shrink: 0; overscroll-behavior: contain;
`;
const Selection = styled.div`
    display: flex; align-items: center; gap: var(--space-1);
    padding: 2px var(--space-1); border-radius: var(--space-1);
    background: var(--neutral-700);
`;
const SelectionLabel = styled.span`font-size: 0.85rem;`;
const QuantityButton = styled.button`
    width: 34px; min-height: 38px; padding: 0;
    border: 1px solid var(--neutral-500); background: var(--neutral-800);
`;
const Footer = styled.footer`
    position: sticky; bottom: 0; display: flex; gap: var(--space-2);
    flex-shrink: 0; z-index: 2;
    padding: var(--space-2); padding-bottom: calc(var(--space-2) + env(safe-area-inset-bottom, 0px)); background: var(--neutral-900);
    border-top: 1px solid var(--neutral-700);
`;
const SaveButton = styled.button`
    border: 1px solid var(--success-500); background: var(--success-900); flex: 1;
`;
const CancelButton = styled.button`
    background: var(--danger-950); border: 1px solid var(--danger-500); flex: 1;
`;
const ModeSwitch = styled.div`
    display: flex; gap: var(--space-1); padding: var(--space-1) var(--space-2);
    button { flex: 1; min-height: 44px; padding: var(--space-1); background: transparent;
        border: 1px solid var(--neutral-700); border-radius: 6px; transform: none; }
    button:hover, button:active { transform: none; filter: none; background: var(--neutral-800); color: white; }
    button.selected, button.selected:hover { background: var(--royal-500); color: white; }
`;

const BatchError = styled.p`
    margin: var(--space-1) var(--space-2);
    color: var(--danger-300);
    font-size: var(--font-size-small);
`;
