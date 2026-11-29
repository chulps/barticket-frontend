import type { MenuItem, Prices } from "../types/Menu";

export type CustomDrinkPrice = { unitPrice: number; requestKey: string };

export const MAX_CUSTOM_DRINK_PRICE = 1_000_000;

export function parseCustomDrinkPrice(value: string): number | undefined {
    const normalized = value.normalize("NFKC").trim();
    if (!/^\d+$/.test(normalized)) return undefined;
    const price = Number(normalized);
    return price <= MAX_CUSTOM_DRINK_PRICE ? price : undefined;
}

export function isCustomCocktail(name: string): boolean {
    return /^(custom cocktail|カスタムカクテル)(?:\s*\(|$)/i.test(name.normalize("NFKC").trim());
}

export type SelectedDrink = {
    item: MenuItem;
    priceKey: keyof Prices;
    quantity: number;
    custom?: CustomDrinkPrice;
};

export function addSelection(selected: SelectedDrink[], item: MenuItem, priceKey: keyof Prices): SelectedDrink[] {
    if (item.inStock === false || item.category === "Cocktail Ingredients" || item.prices?.[priceKey] === undefined) return selected;
    const index = selected.findIndex((entry) => !entry.custom && entry.item.id === item.id && entry.priceKey === priceKey);
    if (index === -1) return [...selected, { item, priceKey, quantity: 1 }];
    return selected.map((entry, i) => i === index
        ? { ...entry, quantity: Math.min(99, entry.quantity + 1) }
        : entry);
}

export function changeSelectionQuantity(selected: SelectedDrink[], itemId: number, priceKey: keyof Prices, change: number, requestKey?: string): SelectedDrink[] {
    return selected.flatMap((entry) => {
        if (entry.item.id !== itemId || entry.priceKey !== priceKey || entry.custom?.requestKey !== requestKey) return [entry];
        const quantity = Math.min(99, entry.quantity + change);
        return quantity < 1 ? [] : [{ ...entry, quantity }];
    });
}
