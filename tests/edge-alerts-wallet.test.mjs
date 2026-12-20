import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { call, calls, env, HOME_ID, mockInternet, reply, setup, USER } from './helpers/edge.mjs';

const hook = { token: null, headers: { 'x-webhook-secret': 'hook-secret' } };
const shareRequest = {
  type: 'INSERT',
  table: 'share_requests',
  record: { target_home_id: HOME_ID, counterparty_label: 'Neighbour', kw: 1.5, duration_min: 30 },
};

let db;
beforeEach(async () => {
  db = await setup({ alert_preferences: [{ home_id: HOME_ID, email: 'alerts@example.test', email_enabled: true }] });
  env.ALERT_WEBHOOK_SECRET = 'hook-secret';
});

test('send-alert emails a share request and logs a masked address', async () => {
  const { body } = await call('send-alert', shareRequest, hook);
  assert.equal(body.delivery.status, 'sandbox');
  const [logged] = db.rows('alert_delivery_log');
  assert.equal(logged.recipient_masked, 'al***@example.test');
  assert.match(logged.message_preview, /1\.5 kW of solar for 30 minutes/);
});

test('send-alert really sends through Resend when a key is set', async () => {
  env.RESEND_API_KEY = 'resend-key';
  mockInternet({ 'api.resend.com': { id: 'email-1' } });
  const fault = { type: 'INSERT', table: 'activity_log', record: { home_id: HOME_ID, title: 'Cable fault', detail: 'No output' } };
  const { body } = await call('send-alert', fault, hook);
  assert.equal(body.delivery.status, 'sent');
  assert.equal(JSON.parse(calls[0].init.body).subject, 'HomeView Alert: Cable fault');

  mockInternet({ 'api.resend.com': () => reply(422, { message: 'domain not verified' }) });
  const failed = await call('send-alert', fault, hook);
  assert.equal(failed.body.ok, false);
  assert.equal(failed.body.delivery.errorMessage, 'domain not verified');
});

test('send-alert guards the webhook and ignores what it does not handle', async () => {
  assert.equal((await call('send-alert', shareRequest, { ...hook, headers: { 'x-webhook-secret': 'no' } })).status, 401);
  assert.equal((await call('send-alert', { type: 'DELETE', table: 'x', record: {} }, hook)).body.ignored, true);
  assert.equal((await call('send-alert', { type: 'INSERT', table: 'x', record: null }, hook)).body.ignored, true);
  const noHome = { type: 'INSERT', table: 'activity_log', record: {} };
  assert.match((await call('send-alert', noHome, hook)).body.reason, /home_id/);
});

test('send-alert test email checks ownership and respects the off switch', async () => {
  assert.equal((await call('send-alert', { home_id: HOME_ID })).body.ok, true);
  assert.equal((await call('send-alert', { home_id: 'bad' })).status, 400);
  assert.equal((await call('send-alert', { home_id: '22222222-2222-4222-8222-222222222222' })).status, 403);
  db.rows('alert_preferences')[0].email_enabled = false;
  assert.equal((await call('send-alert', { home_id: HOME_ID })).body.skipped, true);
  assert.equal((await call('send-alert', { home_id: HOME_ID }, { token: null })).status, 500);
  assert.equal((await call('send-alert', {}, { method: 'OPTIONS' })).text, 'ok');
});

async function sendOtp() {
  env.RESEND_API_KEY = 'resend-key';
  mockInternet({ 'api.resend.com': { id: 'email-1' } });
  const sent = await call('wallet-email-otp', { action: 'send' });
  assert.equal(sent.body.ok, true);
  return JSON.parse(calls[0].init.body).subject.match(/\d{6}/)[0];
}

test('wallet OTP is stored hashed and works once', async () => {
  const code = await sendOtp();
  assert.ok(!JSON.stringify(db.rows('wallet_email_otps')).includes(code));
  db.rows('wallet_email_otps')[0].consumed_at = null;
  db.rows('wallet_email_otps')[0].attempts = 0;

  assert.equal((await call('wallet-email-otp', { action: 'verify', otp_code: code })).body.verified, true);
  const again = await call('wallet-email-otp', { action: 'verify', otp_code: code });
  assert.match(again.body.error, /No active OTP/);
});

test('wallet OTP counts wrong guesses, locks out and expires', async () => {
  const code = await sendOtp();
  const challenge = db.rows('wallet_email_otps')[0];
  Object.assign(challenge, { consumed_at: null, attempts: 0 });
  const wrong = code === '000000' ? '111111' : '000000';

  const miss = await call('wallet-email-otp', { action: 'verify', otp_code: wrong });
  assert.match(miss.body.error, /Incorrect/);
  assert.equal(challenge.attempts, 1);
  challenge.attempts = 5;
  assert.equal((await call('wallet-email-otp', { action: 'verify', otp_code: code })).status, 429);
  Object.assign(challenge, { attempts: 0, expires_at: new Date(Date.now() - 1000).toISOString() });
  assert.match((await call('wallet-email-otp', { action: 'verify', otp_code: code })).body.error, /expired/);
});

test('wallet OTP rejects bad requests', async () => {
  assert.equal((await call('wallet-email-otp', { action: 'send' })).status, 503);
  env.RESEND_API_KEY = 'resend-key';
  mockInternet({ 'api.resend.com': () => reply(500) });
  assert.equal((await call('wallet-email-otp', { action: 'send' })).status, 502);
  assert.equal((await call('wallet-email-otp', { action: 'verify', otp_code: '12' })).status, 400);
  assert.equal((await call('wallet-email-otp', { action: 'other' })).status, 400);
  db.addUser('no-email', { id: USER.id });
  assert.equal((await call('wallet-email-otp', { action: 'send' }, { token: 'no-email' })).status, 400);
  assert.equal((await call('wallet-email-otp', {}, { token: 'wrong' })).status, 500);
  assert.equal((await call('wallet-email-otp', {}, { method: 'OPTIONS' })).text, 'ok');
});

// The server cannot check a wallet balance yet, so no request may move real money.
test('wallet-payout is switched off, even with RazorpayX keys set', async () => {
  Object.assign(env, { RAZORPAYX_KEY_ID: 'id', RAZORPAYX_KEY_SECRET: 'secret', RAZORPAYX_ACCOUNT_NUMBER: '1' });
  mockInternet({ contacts: { id: 'c1' }, fund_accounts: { id: 'f1' }, payouts: { id: 'p1', status: 'processing' } });
  const withdrawal = { amount_paise: 1_000_000, upi_id: 'anyone@bank', idempotency_key: 'key-1' };

  const { status, body } = await call('wallet-payout', withdrawal);
  assert.equal(status, 503);
  assert.match(body.error, /turned off/);
  assert.equal(calls.length, 0, 'nothing is sent to Razorpay');

  assert.equal((await call('wallet-payout', withdrawal, { token: 'wrong' })).status, 500);
  assert.equal((await call('wallet-payout', {}, { method: 'OPTIONS' })).text, 'ok');
});
