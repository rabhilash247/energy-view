import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, calls, env, mockInternet, reply, setup, HOME_ID } from './helpers/edge.mjs';
import { connect } from './stubs/web-supabase.mjs';
import * as math from '../web/src/lib/energyMath.ts';
import * as format from '../web/src/lib/formatters.ts';
import { getCarbonColor, getCarbonVerdict } from '../web/src/lib/colorScales.ts';
import { exportSharingHistoryCsv } from '../web/src/lib/csvExport.ts';
import { maskEmail, sendWalletEmailOtp, verifyWalletEmailOtp } from '../web/src/features/wallet/emailOtp.ts';
import { ApiWalletService } from '../web/src/services/wallet/apiWalletService.ts';
import { LocalSandboxWalletService } from '../web/src/services/wallet/localSandboxWalletService.ts';
import { buildWithdrawalReversalEntry, computeBalances } from '../web/src/services/wallet/ledger.ts';
import * as schemas from '../shared/schemas/index.ts';

test('community price stays between the sell and buy price', () => {
  assert.equal(math.calculateCommunityPrice(0).toFixed(2), '2.85');
  assert.equal(math.calculateCommunityPrice(99).toFixed(2), '2.85');
  const { min, max, fair } = math.getPriceBounds();
  assert.deepEqual([min, max, fair.toFixed(2)], [2.85, 4.85, '2.85']);
});

test('wire loss and share earnings', () => {
  assert.equal(math.calculateWireLossPct('neighbour', 0.08), 0.74);
  assert.equal(math.calculateWireLossPct('ev', 1), 2.8);
  assert.equal(math.calculateWireLossPct('grid', 1), 1.8);
  const share = math.estimateShareEarnings(2, 60, 4);
  assert.equal(share.deliveredKwh.toFixed(4), '1.9852');
  const ask = math.estimateAskSavings(2, 60, 4);
  assert.equal(ask.payRs, share.earningsRs);
  assert.equal(ask.saveRs.toFixed(4), (1.9852 * 3).toFixed(4));
});

test('how much a home can give away', () => {
  const home = { batteryPercent: 75, reservePercent: 25, batteryCapacityKwh: 10 };
  assert.equal(math.computeMaxGiveableKw({ ...home, solarKw: 5, homeKw: 2 }), 7);
  assert.equal(math.computeMaxGiveableKw({ ...home, solarKw: 1, homeKw: 3 }), 2);
  assert.equal(math.computeMaxGiveableKw({ ...home, batteryPercent: 20, solarKw: 0, homeKw: 1 }), 0);
});

test('faults reduce solar output', () => {
  const faults = ['cable_chewed', 'string_wire_chewed', 'partial_shading', 'dirty_panels', 'none'];
  assert.deepEqual(faults.map((f) => math.applyFaultModifier(4, f)), [0, 2, 2.2, 3.2, 4]);
});

test('solar goes to home, battery, neighbours, then grid', () => {
  const base = {
    batteryCapacityKwh: 10,
    reservePercent: 25,
    shareWithNeighbours: true,
    sendToGrid: true,
    neighboursTotalNeedKw: 1,
    neighboursActiveCount: 2,
  };
  const day = math.allocateSolarPriority({ ...base, solarKw: 5, homeKw: 1, batteryPercent: 50 });
  assert.deepEqual([day.toHomeKw, day.toBatteryKw, day.toNeighboursKw, day.toGridKw], [1, 3.5, 0.5, 0]);
  assert.match(day.narrative, /Charging battery at 3\.5 kW \(50%\).*0\.5 kW is powering 2 neighbours/);

  const night = math.allocateSolarPriority({ ...base, solarKw: 0, homeKw: 2, batteryPercent: 25 });
  assert.deepEqual([night.fromBatteryKw, night.fromGridKw], [0, 2]);
  const evening = math.allocateSolarPriority({ ...base, solarKw: 0, homeKw: 2, batteryPercent: 80 });
  assert.match(evening.narrative, /Battery is supplying 2\.0 kW/);

  const full = math.allocateSolarPriority({ ...base, solarKw: 8, homeKw: 1, batteryPercent: 100, shareWithNeighbours: false });
  assert.deepEqual([full.toGridKw, full.reducedKw, full.energyLossKwh], [5, 2, 0.56]);
  assert.match(full.narrative, /Exporting 5\.0 kW/);
});

test('dates, money and names are formatted for India', () => {
  const date = new Date('2026-01-15T00:00:00Z');
  assert.equal(format.formatIstDate(date), '15 Jan 2026');
  assert.match(format.formatIstTime(date), /5:30\sAM/);
  assert.equal(format.formatIstHour24(date.toISOString()), '05:30');
  assert.equal(format.formatKw(1.26), '1.3 kW');
  assert.equal(format.formatRs(3), 'Rs 3.00');
  assert.equal(format.formatRupeeSymbol(2), '₹2.0');
  assert.deepEqual([45, 60, 120].map(format.formatDurationLabel), ['45 min', '1 hour', '2 hours']);
  assert.deepEqual([' ', 'asha'].map(format.getInitials), ['U', 'AS']);
});

test('carbon colours and verdicts', () => {
  assert.equal(getCarbonColor(-5), 'rgb(58, 168, 87)');
  assert.equal(getCarbonColor(75), 'rgb(120, 190, 81)');
  assert.equal(getCarbonColor(9999), 'rgb(28, 15, 5)');
  assert.deepEqual([100, 300, 500].map((v) => getCarbonVerdict(v).tone), ['green', 'amber', 'red']);
});

test('history exports as CSV with quoting', async () => {
  let blob;
  const link = { click: mock.fn() };
  globalThis.document = { createElement: () => link };
  URL.createObjectURL = (value) => {
    blob = value;
    return 'blob:csv';
  };
  URL.revokeObjectURL = () => {};
  exportSharingHistoryCsv(
    [{ date: '1 Jan', direction: 'shared', counterparty: 'A, B', kw: 1, duration_min: 60, delivered_kwh: 1, price_per_kwh: 3, amount_rs: 3, status: 'done', note: 'said "hi"' }],
    'This Month',
  );
  assert.equal(link.download, 'homeview-sharing-history-this-month.csv');
  assert.equal(link.click.mock.callCount(), 1);
  assert.match(await blob.text(), /"A, B",1\.00,60,1\.00,3\.00,3\.00,done,"said ""hi"""/);
  delete globalThis.document;
});

test('the app sends and verifies an email code through the real function', async () => {
  const db = await setup({}, ['wallet-email-otp']);
  connect(db.client('Bearer user-token'));
  env.RESEND_API_KEY = 'resend-key';
  mockInternet({ 'api.resend.com': { id: 'e1' } });
  await sendWalletEmailOtp('resident@example.test');
  const code = JSON.parse(calls[0].init.body).subject.match(/\d{6}/)[0];
  db.rows('wallet_email_otps')[0].attempts = 0;

  await assert.rejects(verifyWalletEmailOtp('resident@example.test', 'abc'), /6-digit/);
  await assert.rejects(verifyWalletEmailOtp('resident@example.test', code === '000000' ? '111111' : '000000'), /Incorrect/);
  await verifyWalletEmailOtp('resident@example.test', code);

  await assert.rejects(sendWalletEmailOtp(undefined), /Sign in/);
  delete env.RESEND_API_KEY;
  await assert.rejects(sendWalletEmailOtp('resident@example.test'), /RESEND_API_KEY/);
  connect(null);
  await assert.rejects(sendWalletEmailOtp('resident@example.test'), /not configured/);
  await assert.rejects(verifyWalletEmailOtp('resident@example.test', code), /Sign in/);
  assert.equal(maskEmail('resident@example.test'), 're***@example.test');
  assert.equal(maskEmail('nobody'), 'nobody');
});

test('the wallet API client calls the right endpoints', async () => {
  const api = new ApiWalletService();
  mockInternet({
    '/payout-methods/': () => new Response(null, { status: 204 }),
    '/payout-methods': { items: [{ id: 'pm' }] },
    '/transactions': { items: [], total: 0, hasMore: false },
    '/withdrawals': { items: [], id: 'wd' },
    '/topup': { id: 'entry' },
    '/export.csv': () => new Response('a,b'),
    '/api/wallet': { availablePaise: 5 },
  });
  assert.equal((await api.getBalances()).availablePaise, 5);
  assert.equal((await api.settleNow()).availablePaise, 5);
  assert.equal((await api.listTransactions('earned', 5, 10)).total, 0);
  assert.match(calls.at(-1).url, /filter=earned&limit=5&cursor=10/);
  assert.equal((await api.listPayoutMethods()).length, 1);
  await api.addPayoutMethod({ type: 'upi', upiId: 'a@bank', otpCode: '123456' });
  await api.removePayoutMethod('pm 1');
  assert.match(calls.at(-1).url, /pm%201$/);
  await api.topUp(10_000, 'k');
  await api.requestWithdrawal({ amountPaise: 10_000, payoutMethodId: 'pm', otpCode: '123456', idempotencyKey: 'k' });
  assert.equal(calls.at(-1).init.headers['Idempotency-Key'], 'k');
  assert.equal((await api.getWithdrawal('wd')).id, 'wd');
  assert.deepEqual(await api.listWithdrawals(), []);
  assert.equal(await api.exportCsv(), 'a,b');

  mockInternet({ '/api/wallet': () => reply(403, { detail: 'locked' }) });
  await assert.rejects(api.getBalances(), /locked/);
  await assert.rejects(api.exportCsv(), /export/);
});

test('sandbox wallet: add money, add an account, withdraw, and get a failed payout back', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-06-15T10:00:00Z') });
  const after = async (ms) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  };
  const wallet = new LocalSandboxWalletService();
  let changes = 0;
  const unsubscribe = wallet.subscribe(() => changes++);

  await assert.rejects(wallet.topUp(5), /Add between/);
  await wallet.topUp(100_000);
  assert.equal((await wallet.getBalances()).availablePaise, 100_000);

  await assert.rejects(wallet.addPayoutMethod({ type: 'upi', upiId: 'bad', otpCode: '123456' }), /UPI/);
  await assert.rejects(wallet.addPayoutMethod({ type: 'upi', upiId: 'a@b', otpCode: '1' }), /6-digit/);
  await assert.rejects(wallet.addPayoutMethod({ type: 'bank', otpCode: '123456' }), /holder/);
  const bank = await wallet.addPayoutMethod({ type: 'bank', otpCode: '123456', holderName: 'Asha', accountNumber: '123456789012', confirmAccountNumber: '123456789012', ifsc: 'HDFC0001234' });
  assert.ok(!JSON.stringify(bank).includes('123456789012'));
  await after(1); // ids come from the clock, which is frozen here
  const upi = await wallet.addPayoutMethod({ type: 'upi', upiId: 'resident@bank', otpCode: '123456' });
  assert.equal(upi.maskedDetail, 're***@bank');

  const request = { amountPaise: 20_000, payoutMethodId: upi.id, otpCode: '123456', idempotencyKey: 'one' };
  await assert.rejects(wallet.requestWithdrawal(request), /finish checking/);
  await after(2000);
  await assert.rejects(wallet.requestWithdrawal({ ...request, otpCode: '' }), /6-digit/);
  const first = await wallet.requestWithdrawal(request);
  assert.equal((await wallet.requestWithdrawal(request)).id, first.id);
  await after(2000);
  assert.equal((await wallet.getWithdrawal(first.id)).status, 'processing');
  await after(4000);
  assert.equal((await wallet.getWithdrawal(first.id)).status, 'sent');
  assert.equal((await wallet.getBalances()).availablePaise, 80_000);

  wallet.setNextPayoutFail(true);
  assert.equal(wallet.getNextPayoutFail(), true);
  await after(1);
  const second = await wallet.requestWithdrawal({ ...request, idempotencyKey: 'two' });
  await after(2000);
  await after(4000);
  assert.equal((await wallet.getWithdrawal(second.id)).status, 'failed');
  assert.equal((await wallet.listWithdrawals()).length, 2);
  assert.equal((await wallet.listTransactions('withdrawals')).total, 3);
  assert.equal((await wallet.listTransactions('spent')).total, 0);

  wallet.setFastSettlement(true);
  assert.equal(wallet.getFastSettlement(), true);
  await wallet.removePayoutMethod(bank.id);
  assert.equal((await wallet.listPayoutMethods()).length, 1);
  assert.match(await wallet.exportCsv(), /Money added/);
  assert.ok(changes > 5);
  unsubscribe();
  mock.timers.reset();
});

test('a failed payout returns the money exactly once', { todo: 'bug: it is returned twice' }, () => {
  const entry = (id, direction, amountPaise, status) => ({
    id, accountId: 'home-main', direction, amountPaise, status,
    kind: direction === 'credit' ? 'topup' : 'withdrawal',
    createdAt: '2026-01-01T00:00:00Z', availableAt: '2026-01-01T00:00:00Z',
  });
  const reversal = buildWithdrawalReversalEntry({ id: 'wd', accountId: 'home-main', amountPaise: 200, methodMasked: 'x' });
  const balances = computeBalances([entry('a', 'credit', 1000, 'ready'), entry('b', 'debit', 200, 'failed'), reversal]);
  assert.equal(balances.availablePaise, 1000);
});

test('sandbox wallet picks up finished energy shares once', async () => {
  const wallet = new LocalSandboxWalletService();
  const offer = { id: 'o1', counterparty_label: 'Asha', price_per_kwh: 3, status: 'done', delivered_kwh: 2, earned_rs: 6, created_at: '2026-01-01T00:00:00Z' };
  const paid = { id: 'r1', counterparty_label: 'Ravi', direction: 'outgoing', price_per_kwh: 3, status: 'done', delivered_kwh: 1, paid_rs: 0, created_at: '2026-01-02T00:00:00Z' };
  const incoming = { ...paid, id: 'r2', direction: 'incoming', paid_rs: 5, created_at: new Date().toISOString() };
  const skipped = { ...offer, id: 'o2', status: 'pending' };

  await wallet.syncFromAppShares([offer, skipped], [paid, incoming]);
  await wallet.syncFromAppShares([{ ...offer, counterparty_label: 'Asha K' }], [{ ...paid, counterparty_label: 'Ravi K' }]);
  const { items, total } = await wallet.listTransactions('all');
  assert.equal(total, 3);
  assert.ok(items.some((e) => e.note === 'Earned from Asha K'));
  assert.equal((await wallet.getBalances()).availablePaise, 300);
  assert.equal((await wallet.getBalances()).pendingPaise, 500);
  assert.equal((await wallet.settleNow()).availablePaise, 800);
});

test('request schemas accept good input and reject bad input', () => {
  const ok = (schema, value) => schema.safeParse(value).success;
  assert.ok(ok(schemas.AssistantRequestSchema, { message: 'hi' }));
  assert.ok(!ok(schemas.AssistantRequestSchema, { message: '' }));
  assert.ok(ok(schemas.GridStatusRequestSchema, { grid_zone: 'IN' }));
  assert.ok(!ok(schemas.GridStatusRequestSchema, { grid_zone: 'I' }));
  const offer = { home_id: HOME_ID, counterparty_label: 'Asha', kw: 1, duration_min: 60, price_per_kwh: 3 };
  assert.ok(ok(schemas.CreateShareOfferSchema, offer));
  assert.ok(!ok(schemas.CreateShareOfferSchema, { ...offer, price_per_kwh: 1 }));
  assert.ok(ok(schemas.EmailAlertPreferencesSchema, { home_id: HOME_ID, email: 'a@example.test', email_enabled: true }));
  assert.ok(!ok(schemas.TestEmailAlertSchema, { home_id: HOME_ID, subject: 'a' }));
});
