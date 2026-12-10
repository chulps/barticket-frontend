import { test, expect } from '@playwright/test';

const date = '2026-10-31';
const shift = { id: 3, business_date: date, status: 'open', punches: [{ user_id: 7, clock_out: null }], staff_hours: [] };
const drink = { id: 51, menu_item_id: 1, name: 'Highball', quantity: 2, unit_price: 700, subtotal: 1400 };
const staffDrink = { id: -52, menu_item_id: 3, name: 'Staff highball', quantity: 1, unit_price: 500, subtotal: 500, staff_drink: true };
const ticket = (id, name, patch = {}) => ({
  id, name, status: 'open', shift_id: 3, guest_count: 4, waived_cover_count: 1, returning_guest_count: 1,
  cover_charge_per_person: 800, cover_charge_total: 1600, items: [drink, staffDrink], total: 3500,
  created_at: 1793448000, payment: null, payments: [], amount_paid: 0,
  check_revision: `revision-${id}`, can_rearrange_checks: true, service_status: 'active',
  service_business_date: date, ...patch,
});

async function setup(page, locale = 'en', capability = true, clockedIn = true) {
  const rows = new Map([
    [11, ticket(11, 'Front booth', capability ? {} : { check_revision: undefined, can_rearrange_checks: undefined })],
    [12, ticket(12, 'Window booth')], [13, ticket(13, 'Other shift', { shift_id: 9 })],
    [14, ticket(14, 'Other night', { service_business_date: '2026-10-30' })],
    [15, ticket(15, 'Already started payment', { amount_paid: 300, can_rearrange_checks: false })],
  ]);
  const state = { writes: [], reads: [], nextError: null, release: null, hold: false };
  await page.clock.setFixedTime(new Date(`${date}T12:00:00Z`));
  await page.addInitScript(locale => {
    localStorage.setItem('barticket_token', 'MOCK_CHECK_REARRANGEMENT');
    localStorage.setItem('barticket_locale', locale);
  }, locale);
  await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await page.route('http://127.0.0.1:8765/**', async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
    const reply = (json, status = 200) => route.fulfill({ status, json, headers });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() !== 'GET') {
      state.writes.push({ path, body: request.postDataJSON(), key: request.headers()['idempotency-key'] });
      if (state.hold) await new Promise(resolve => { state.release = resolve; });
      if (state.nextError) {
        const status = state.nextError; state.nextError = null;
        return reply({ detail: 'Synthetic error' }, status);
      }
      if (path === '/tickets/11/split') {
        const child = ticket(20, 'New split check', { items: [{ ...drink, id: 101, quantity: 1, subtotal: 700 }], total: 1500, guest_count: 3, cover_charge_total: 800 });
        rows.set(11, ticket(11, 'Front booth', { check_revision: 'revision-11-after', items: [{ ...drink, quantity: 1, subtotal: 700 }, staffDrink], total: 2000, guest_count: 1, waived_cover_count: 0, returning_guest_count: 0, cover_charge_total: 800 }));
        rows.set(20, child);
        return reply(child, 201);
      }
      if (path === '/tickets/11/combine') {
        const target = ticket(11, 'Front booth', { total: 7000, check_revision: 'revision-11-combined' });
        rows.set(11, target);
        rows.set(12, ticket(12, 'Window booth', { status: 'cancelled', service_status: 'cancelled',
          total: 0, can_rearrange_checks: false, combined_into_ticket_id: 11 }));
        return reply(target);
      }
      return reply({ detail: 'Unexpected write' }, 500);
    }
    state.reads.push(path);
    if (/^\/tickets\/\d+$/.test(path)) {
      const row = rows.get(Number(path.split('/').at(-1)));
      return row ? reply(row) : reply({ detail: 'No active check found' }, 404);
    }
    return reply({
      '/auth/me': { id: 7, name: 'Fixture manager', role: 'manager' },
      '/auth/status': { has_accounts: true, google_enabled: false },
      '/menu': { items: [] }, '/shifts/current': { ...shift, punches: clockedIn ? shift.punches : [] }, '/venue-status': { business_date: date, status: 'open' },
      '/tickets': [...rows.values()], '/notices': { notices: [] }, '/users/recipients': [],
    }[path] ?? {});
  });
  await page.goto('/tickets');
  await page.getByRole('button', { name: /Front booth/ }).click();
  return state;
}

test('splits selected quantity and guests on narrow Japanese layout; no payment', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  const state = await setup(page, 'ja');
  await page.getByRole('button', { name: '伝票を分ける' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('spinbutton', { name: /Staff highball/ })).toHaveCount(0);
  await dialog.getByRole('spinbutton', { name: /Highball/ }).fill('1');
  await dialog.getByRole('spinbutton', { name: '移す人数' }).fill('3');
  await dialog.getByRole('spinbutton', { name: '移すカバー免除人数' }).fill('1');
  await dialog.getByRole('spinbutton', { name: '移す再来店人数' }).fill('1');
  await expect(dialog.getByText(/新しい伝票（予定額）/)).toContainText('¥1,500');
  await expect(dialog.getByText(/元の伝票（予定額）/)).toContainText('¥2,000');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  state.hold = true;
  const send = dialog.getByRole('button', { name: '新しい伝票を作る' });
  await send.evaluate(node => { node.click(); node.click(); });
  await expect.poll(() => typeof state.release).toBe('function');
  await expect(dialog.getByRole('button', { name: '保存中…' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeVisible();
  state.release();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => state.reads.filter(path => path === '/tickets').length).toBeGreaterThan(1);
  expect(state.reads).toEqual(expect.arrayContaining(['/tickets/11', '/tickets/20']));
  expect(state.writes).toEqual([{ path: '/tickets/11/split', key: expect.any(String), body: {
    items: [{ item_id: 51, quantity: 1 }], guest_count: 3, waived_cover_count: 1,
    returning_guest_count: 1, expected_revision: 'revision-11',
  }}]);
});

test('combines same-date eligible checks, preserves selection, and reuses key on retry', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const state = await setup(page);
  await page.getByRole('button', { name: 'Combine checks' }).click();
  const dialog = page.getByRole('dialog');
  const select = dialog.getByRole('combobox', { name: 'Check to move' });
  await select.focus();
  await page.keyboard.press('ArrowDown');
  await expect(dialog.getByRole('listbox').getByRole('option')).toHaveCount(2);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(select).toHaveAttribute('data-select-value', '12');
  await expect(dialog.getByText(/Combined check estimate/)).toContainText('¥7,000');
  state.nextError = 503;
  await dialog.getByRole('button', { name: 'Combine checks' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Couldn’t confirm');
  await expect(select).toHaveAttribute('data-select-value', '12');
  await expect(select).toBeDisabled();
  await dialog.getByRole('button', { name: 'Retry same change' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Window booth/ })).toHaveCount(0);
  expect(state.reads).toEqual(expect.arrayContaining(['/tickets/11', '/tickets/12']));
  expect(state.writes).toHaveLength(2);
  expect(state.writes[0]).toEqual({ path: '/tickets/11/combine', key: expect.any(String), body: {
    source_ticket_id: 12, expected_revision: 'revision-11', source_expected_revision: 'revision-12',
  }});
  expect(state.writes[1]).toEqual(state.writes[0]);
  await expect(page.getByText('Checks combined', { exact: true })).toBeVisible();
  await expect(page.getByText('Ticket cancelled', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancelled', exact: true }).click();
  await expect(page.getByRole('complementary').getByText('No cancelled tickets')).toBeVisible();
  await expect(page.getByRole('button', { name: /Window booth/ })).toHaveCount(0);
});

test('old API leaves both rearrangement actions hidden', async ({ page }) => {
  const state = await setup(page, 'en', false);
  await expect(page.getByRole('button', { name: 'Close ticket' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Split check' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Combine checks' })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});

test('a stale revision keeps selections visible without offering a blind retry', async ({ page }) => {
  const state = await setup(page);
  await page.getByRole('button', { name: 'Split check' }).click();
  const dialog = page.getByRole('dialog');
  const quantity = dialog.getByRole('spinbutton', { name: /Highball/ });
  await quantity.fill('1');
  state.nextError = 409;
  await dialog.getByRole('button', { name: 'Create new check' }).click();
  await expect(dialog.getByRole('alert')).toContainText('A check changed');
  await expect(quantity).toHaveValue('1');
  await expect(dialog.getByRole('button', { name: 'Create new check' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(state.writes.map(write => write.path)).toEqual(['/tickets/11/split']);
});

test('cannot rearrange checks without being clocked in', async ({ page }) => {
  const state = await setup(page, 'en', true, false);
  await expect(page.getByText('Not clocked in', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Split check' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Combine checks' })).toHaveCount(0);
  expect(state.writes).toEqual([]);
});
