import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
function moduleWithApi(path, response) {
    const calls = [];
    const client = { apiRequest: async (url, options) => { calls.push([url, options]); return response; }, getToken: () => "" };
    const dependencies = {
        "./client": client,
        "./sessionRead": { createSessionRead: () => () => Promise.resolve(null) },
        "../hooks/ticketReadScope": {},
    };
    const compiled = ts.transpileModule(source(path), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const exports = {};
    new Function("exports", "require", "window", compiled)(exports, specifier => {
        assert.ok(Object.hasOwn(dependencies, specifier), "Unexpected runtime import: " + specifier);
        return dependencies[specifier];
    }, { addEventListener() {} });
    return { exports, calls };
}

test("account-free guest registration and reads are shift-scoped", async () => {
    const guest = { id: 12, shift_id: 31, name: "架空のゲスト" };
    const { exports: { accountApi }, calls } = moduleWithApi("src/api/account.ts", guest);
    assert.deepEqual(await accountApi.registerGuestBartender(31, guest.name), guest);
    await accountApi.guestBartenders(31);
    assert.deepEqual(calls, [
        ["/shifts/31/guest-bartenders", { method: "POST", body: { name: guest.name } }],
        ["/shifts/31/guest-bartenders", undefined],
    ]);
});

test("guest and employee ticket writes use mutually exclusive identities", async () => {
    const { exports: { ticketsApi }, calls } = moduleWithApi("src/api/tickets.ts", {});
    await ticketsApi.addStaffDrink(21, 12, null, "standard", 1);
    await ticketsApi.addGuestStaffDrink(21, 12, 9, "small", 1, "fixture-request-key");
    assert.deepEqual(calls, [
        ["/tickets/21/staff-drinks", { method: "POST", body: { staff_id: 12, menu_item_id: null, price_key: "standard", quantity: 1 } }],
        ["/tickets/21/staff-drinks", { method: "POST", body: { guest_recipient_id: 12, menu_item_id: 9, price_key: "small", quantity: 1 }, headers: { "Idempotency-Key": "fixture-request-key" } }],
    ]);
});

test("an acknowledged guest drink retains its stable ID and historical name", () => {
    const { exports: { toTicket } } = moduleWithApi("src/api/tickets.ts", {});
    const item = {
        id: -1, menu_item_id: null, staff_drink: true, staff_id: null, guest_recipient_id: 12,
        staff_name: "Fictional Guest", name: "Staff Drink", drink_name: "Staff Drink",
        price_key: "standard", quantity: 1, unit_price: 500, subtotal: 500,
    };
    const row = toTicket({ id: 83, status: "open", shift_id: 31, items: [item], guest_count: 0 }).items[0];
    for (const key of ["id", "staff_id", "guest_recipient_id", "staff_name", "drink_name", "quantity", "subtotal"]) {
        assert.equal(row[key], item[key]);
    }
});

test("closed-day manager view uses server-confirmed guest totals without mixing employee pay", () => {
    const s = source("src/pages/Analytics.tsx");
    assert.match(s, /range === "day" && selected\?\.status === "closed"\s*&&\s*selected\.id !== null && selected\.id > 0 && account\?\.role === "manager"/);
    assert.match(s, /useAnalyticsData<ShiftReport\[\]>\("\/shifts", signedIn && canReadGuestBonus\)/);
    assert.match(s, /row\.status === "closed" && row\.id === selected\?\.id\s*&&\s*row\.business_date === selected\.business_date/);
    assert.doesNotMatch(s, /selected\.guest_staff_drink_bonus/);
    assert.match(s, /yen\(item\.bonus_yen\)/);
    assert.match(s, /yen\(report\.total_bonus_yen\)/);
    assert.doesNotMatch(source("src/pages/Profile.tsx"), /guest_staff_drink_bonus/);
});

test("ticket picker admits guest selection only for its current open shift and retries the same intent key", () => {
    const dash = source("src/pages/Dashboard.tsx");
    const picker = source("src/components/AddStaffDrink.tsx");
    assert.match(dash, /selectedTicket\.shiftId === shiftLookup\.shiftId/);
    assert.match(dash, /canRegisterGuestBartender=\{me\?\.role === "manager"\}/);
    assert.match(picker, /created\.shift_id !== guestShiftId/);
    assert.match(picker, /if \(guestAttempt\.current\?\.selection !== selection\)/);
    assert.match(picker, /if \(confirmed && selectedGuest\) guestAttempt\.current = null/);
});

test("normalized duplicate requires explicit guest choice rather than guessing identity", () => {
    const picker = source("src/components/AddStaffDrink.tsx");
    const registration = picker.slice(picker.indexOf("const registerGuest"), picker.indexOf("const matches"));
    assert.match(registration, /setGuest\(null\);\s*setStaffId\(""\);/);
    const duplicate = registration.slice(registration.indexOf("error.status === 409"), registration.indexOf("Could not add guest bartender"));
    assert.match(duplicate, /error\.detail\.code === "GUEST_BARTENDER_NAME_EXISTS"/);
    assert.match(duplicate, /Select the existing guest or enter a distinguishing name/);
    assert.match(duplicate, /accountApi\.guestBartenders\(guestShiftId\)/);
    assert.doesNotMatch(duplicate, /setGuest\(/);
});
