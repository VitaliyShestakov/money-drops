import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, update, settle, isAuto, rateMicro, MICRO, sessionTime, sessionMicro, sessionAmount } from '../model.js';

const base = 1_800_000_000_000;
function ready() {
  let state = update(initialState(base), { type: 'login' }, base);
  state = update(state, { type: 'join' }, base);
  return update(state, { type: 'verify' }, base);
}
test('channel verification gates the demo account', () => {
  let state = update(initialState(base), { type: 'login' }, base);
  assert.equal(update(state, { type: 'verify' }, base).auth, 'channel');
  assert.equal(ready().auth, 'ready');
});
test('free mode requires a manual start; an hour earns exactly 0.03 rubles', () => {
  let state = ready();
  assert.equal(settle(state, base + 3_600_000).balanceMicro, state.balanceMicro);
  state = update(state, { type: 'start' }, base);
  const next = settle(state, base + 3_600_000);
  assert.equal(next.balanceMicro - state.balanceMicro, 30_000);
  assert.equal(next.elapsedMs, 3_600_000);
});
test('fractional accrual survives short ticks and JSON persistence', () => {
  let state = update(ready(), { type: 'start' }, base);
  const start = state.balanceMicro;
  for (let i = 1; i <= 3600; i++) state = settle(JSON.parse(JSON.stringify(state)), base + i * 1000);
  assert.equal(state.balanceMicro - start, 30_000);
  assert.equal(state.carry, 0);
});
test('blocked scenarios stop accrual and free mode needs a new manual start', () => {
  for (const scenario of ['paused', 'muted', 'hidden', 'offline']) {
    let state = update(ready(), { type: 'start' }, base);
    state = update(state, { type: 'scenario', value: scenario }, base + 1000);
    const balance = state.balanceMicro;
    assert.equal(state.running, false);
    state = settle(state, base + 60_000);
    assert.equal(state.balanceMicro, balance);
    state = update(state, { type: 'scenario', value: 'youtube' }, base + 60_000);
    assert.equal(state.running, false);
  }
});
test('auto starts and resumes; disabling it or expiry stops automatic accrual', () => {
  let state = update(ready(), { type: 'subscribe' }, base);
  assert.ok(isAuto(state, base));
  assert.equal(state.running, true);
  state = update(state, { type: 'scenario', value: 'muted' }, base + 1000);
  assert.equal(state.running, false);
  state = update(state, { type: 'scenario', value: 'twitch' }, base + 2000);
  assert.equal(state.running, true);
  state = update(state, { type: 'autostart', value: false }, base + 3000);
  assert.equal(state.running, false);
  state = update(state, { type: 'autostart', value: true }, base + 4000);
  const expiry = state.planUntil;
  state = settle(state, expiry);
  const balance = state.balanceMicro;
  assert.equal(state.plan, 'free');
  assert.equal(state.running, false);
  assert.equal(settle(state, expiry + 3_600_000).balanceMicro, balance);
});
test('both tiers earn at the same rate', () => {
  const free = update(ready(), { type: 'start' }, base);
  const auto = update(ready(), { type: 'subscribe' }, base);
  assert.equal(settle(free, base + 60_000).balanceMicro, settle(auto, base + 60_000).balanceMicro);
});
test('withdrawal validates, reserves the balance, persists and cannot be duplicated', () => {
  const state = ready();
  assert.throws(() => update(state, { type: 'withdraw', wallet: 'bad' }, base));
  assert.throws(() => update({ ...state, balanceMicro: 9 * MICRO }, { type: 'withdraw', wallet: '41001234567890' }, base));
  const next = update(state, { type: 'withdraw', wallet: '41001234567890' }, base);
  assert.equal(next.balanceMicro, 0);
  assert.equal(next.reservedMicro, state.balanceMicro);
  assert.equal(next.withdrawals.length, 1);
  assert.equal(next.history[0].type, 'withdrawal');
  assert.throws(() => update({ ...next, balanceMicro: 20 * MICRO }, { type: 'withdraw', wallet: '41001234567890' }, base + 1000));
  assert.equal(JSON.parse(JSON.stringify(next)).reservedMicro, 12_480_000);
});
test('a reset restores the welcome screen; session time supports long streams', () => {
  const next = update(update(ready(), { type: 'subscribe' }, base), { type: 'reset' }, base);
  assert.equal(next.auth, 'guest');
  assert.equal(next.plan, 'free');
  assert.equal(next.balanceMicro, 12_480_000);
  assert.equal(sessionTime(25 * 3_600_000 + 61_000), '25:01:01');
});

test('the live counter shows real sub-kopeck accrual between ledger ticks without changing money', () => {
  const state = update(ready(), { type: 'start' }, base);
  const snapshot = structuredClone(state);
  assert.equal(sessionAmount(sessionMicro(state, base)), '0,000000');
  assert.equal(sessionAmount(sessionMicro(state, base + 120)), '0,000001');
  assert.equal(sessionAmount(sessionMicro(state, base + 1200)), '0,000010');
  const committed = settle(state, base + 4200);
  assert.equal(sessionMicro(state, base + 4200), committed.balanceMicro - state.balanceMicro);
  assert.deepEqual(state, snapshot, 'animation must not mutate the ledger');
  const stopped = update(state, { type: 'stop' }, base + 4200);
  assert.equal(sessionMicro(stopped, base + 60_000), sessionMicro(stopped, base + 4200));
  assert.equal(sessionAmount(10_123_456), '10,123456');
});

test('Boost applies double rate only after upgrade, preserving the earlier session earnings', () => {
  let state = update(ready(), { type: 'start' }, base);
  state = settle(state, base + 3_600_000);
  const before = state.balanceMicro;
  state = update(state, { type: 'subscribe', plan: 'boost' }, base + 3_600_000);
  assert.equal(rateMicro(state, base + 3_600_000), 60_000);
  assert.equal(state.balanceMicro, before);
  assert.equal(sessionMicro(state, base + 3_600_000), 30_000);
  assert.equal(sessionMicro(state, base + 5_400_000), 60_000);
  state = settle(state, base + 7_200_000);
  assert.equal(state.balanceMicro - before, 60_000);
  assert.equal(state.sessionEarnedMicro, 90_000);
  assert.equal(sessionMicro(state, base + 7_200_000), 90_000);
  assert.ok(isAuto(state, base + 7_200_000));
});
test('Boost pauses, resumes and expires without overpaying when autostart is disabled', () => {
  let state = update(ready(), { type: 'subscribe', plan: 'boost' }, base);
  state = update(state, { type: 'scenario', value: 'muted' }, base + 1000);
  const paused = state.balanceMicro;
  state = settle(state, base + 60_000);
  assert.equal(state.balanceMicro, paused);
  state = update(state, { type: 'scenario', value: 'twitch' }, base + 60_000);
  assert.ok(state.running);
  state = update(state, { type: 'autostart', value: false }, base + 60_000);
  state = update(state, { type: 'start' }, base + 60_000);
  const expiry = state.planUntil;
  const end = settle(state, expiry);
  const after = settle(state, expiry + 3_600_000);
  assert.equal(after.balanceMicro, end.balanceMicro);
  assert.equal(after.plan, 'free');
  assert.equal(after.running, false);
  assert.equal(rateMicro(after, expiry + 3_600_000), 30_000);
});
test('old saved sessions migrate without changing the balance', () => {
  const legacy = update(ready(), { type: 'start' }, base);
  delete legacy.sessionEarnedMicro;
  legacy.elapsedMs = 3_600_000;
  legacy.running = false;
  const next = settle(legacy, base);
  assert.equal(next.sessionEarnedMicro, 30_000);
  assert.equal(next.balanceMicro, legacy.balanceMicro);
});
