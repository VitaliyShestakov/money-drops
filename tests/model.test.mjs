import { test } from 'node:test';
import assert from 'node:assert/strict';
import { initialState, update, settle, isAuto, rateMicro, MICRO, sessionTime, sessionMicro, sessionAmount, sessionMicroExact, remoteCounterState } from '../model.js';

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

test('confirmed counter stays continuous across uneven heartbeat batches and repeated API polls',()=>{
  const next=(earned)=>({remote:true,running:true,sessionId:'session',sessionEarnedMicro:earned});
  let state=remoteCounterState(next(0),null,base),last=0,lastChange=base+6000,maxGap=0;
  const confirmations=new Map([[6000,41],[10000,83],[16000,125],[20000,167],[26000,208]]);
  for(let time=0;time<=30000;time+=50){
    const now=base+time;
    if(confirmations.has(time)){
      const before=sessionMicroExact(state,now);
      state=remoteCounterState(next(confirmations.get(time)),state,now);
      assert.equal(sessionMicroExact(state,now),before,'confirmations must not jump the displayed position');
    }else if(time%2000===0)state=remoteCounterState(next(state.sessionEarnedMicro),state,now);
    const value=sessionMicro(state,now);
    assert.ok(value>=last);assert.ok(value<=state.sessionEarnedMicro);
    if(value>last&&time>=6000){maxGap=Math.max(maxGap,now-lastChange);lastChange=now;}
    last=value;
  }
  assert.ok(maxGap<=300,'confirmed counter must not stall between heartbeat batches');
});
test('confirmed interpolation keeps fractions on refresh and freezes on pause',()=>{
  let state=remoteCounterState({sessionId:'one',running:true,sessionEarnedMicro:0},null,base);
  state=remoteCounterState({sessionId:'one',running:true,sessionEarnedMicro:41},state,base+5000);
  const before=sessionMicroExact(state,base+6234);assert.ok(!Number.isInteger(before));
  state=remoteCounterState({sessionId:'one',running:true,sessionEarnedMicro:82},state,base+6234);
  assert.equal(sessionMicroExact(state,base+6234),before);
  state=remoteCounterState({...state,running:false},state,base+7000);
  assert.equal(sessionMicro(state,base+7000),82);assert.equal(sessionMicro(state,base+60000),82);
  const restarted=remoteCounterState({sessionId:'two',running:true,sessionEarnedMicro:0},state,base+8000);
  assert.equal(sessionMicro(restarted,base+8000),0);
});

test('pause and resume during interpolation never roll confirmed session earnings backwards',()=>{
  const make=(earned,running=true)=>({sessionId:'same',sessionEarnedMicro:earned,running});
  let state=remoteCounterState(make(0),null,base);
  state=remoteCounterState(make(100),state,base+5000);
  assert.ok(sessionMicro(state,base+6000)<100);
  state=remoteCounterState(make(100,false),state,base+6000);
  const paused=sessionMicro(state,base+6000);assert.equal(paused,100);
  state=remoteCounterState(make(100),state,base+6200);
  for(let time=6200;time<=12000;time+=50)assert.ok(sessionMicro(state,base+time)>=paused);
  state=remoteCounterState(make(90),state,base+7000);
  assert.equal(state.sessionEarnedMicro,100,'late responses cannot reduce already confirmed money');
  assert.ok(sessionMicro(state,base+7000)>=paused);
});
