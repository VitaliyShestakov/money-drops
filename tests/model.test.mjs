import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initialState,update,settle,isAuto,rateMicro,MICRO,sessionTime,sessionMicro,sessionAmount,remoteCounterState,viewingCounters,COIN_CATCH_UP_MS} from '../model.js';
const base=1_800_000_000_000;
function ready(){let state=update(initialState(base),{type:'login'},base);state=update(state,{type:'join'},base);return update(state,{type:'verify'},base);}
const paid=(plan='auto')=>({...ready(),plan,planUntil:base+30*86400000});
test('new demo uses a separate zero coin balance and subscription verification still gates access',()=>{assert.equal(initialState(base).currency,'WATCH_COIN');assert.equal(initialState(base).balanceMicro,0);assert.equal(update(update(initialState(base),{type:'login'},base),{type:'verify'},base).auth,'channel');assert.equal(ready().auth,'ready');});
test('100 coins per hour requires viewing and a manual start on Free',()=>{const state=ready();assert.equal(settle(state,base+3600000).balanceMicro,0);const active=update(state,{type:'start'},base);assert.equal(settle(active,base+3600000).balanceMicro,100*MICRO);});
test('tiny viewing intervals and persistence do not lose coin fractions',()=>{let state=update(ready(),{type:'start'},base);for(let i=1;i<=3600;i++)state=settle(JSON.parse(JSON.stringify(state)),base+i*1000);assert.equal(state.balanceMicro,100*MICRO);assert.equal(state.carry,0);});
test('blocked scenarios freeze coins and Auto resumes only under eligible conditions',()=>{for(const scenario of ['muted','paused','hidden','offline']){let state=update(paid(),{type:'scenario',value:scenario},base);assert.equal(state.running,false);state=settle(state,base+60000);assert.equal(state.balanceMicro,0);state=update(state,{type:'scenario',value:'twitch'},base+60000);assert.equal(state.running,true);}});
test('server-issued plan fixtures give 100/200 coins; disabling Auto and expiry stop automatic viewing',()=>{const auto=settle(paid(),base),boost=settle(paid('boost'),base);assert.equal(rateMicro(auto,base),100*MICRO);assert.equal(rateMicro(boost,base),200*MICRO);assert.equal(settle(auto,base+3600000).balanceMicro,100*MICRO);assert.equal(settle(boost,base+3600000).balanceMicro,200*MICRO);const off=update(auto,{type:'autostart',value:false},base+1000);assert.equal(off.running,false);const expired=settle(boost,boost.planUntil);assert.equal(expired.plan,'free');assert.equal(expired.running,false);assert.equal(isAuto(expired,boost.planUntil),false);});
test('viewing model cannot buy a subscription or spend coins on withdrawn cash',()=>{const state=ready();assert.equal(update(state,{type:'subscribe',plan:'boost'},base).plan,'free');assert.equal(update(state,{type:'withdraw',wallet:'41001234567890'},base).balanceMicro,0);});
test('counter projects demo coin fractions without mutating confirmed state and freezes on stop',()=>{const state=update(ready(),{type:'start'},base),copy=structuredClone(state);assert.equal(sessionAmount(sessionMicro(state,base+120)),'0,00');assert.deepEqual(state,copy);const stopped=update(state,{type:'stop'},base+4200);assert.equal(sessionMicro(stopped,base+60000),sessionMicro(stopped,base+4200));assert.equal(sessionAmount(10_123_456),'10,12');assert.equal(sessionAmount(999_999),'0,99');assert.equal(sessionAmount(1_000_000),'1,00');assert.equal(sessionTime(25*3600000+61000),'25:01:01');});

test('the current session rolls confirmed coins while account totals wait for a pause',()=>{
  const first = {sessionId:'one', running:true, sessionEarnedMicro:350_000, balanceMicro:728_350_000, todayMicro:28_350_000, elapsedMs:23_000};
  const initial = remoteCounterState(first, null, base);
  const receivedAt = base + 5000;
  const next = {...first, sessionEarnedMicro:500_000, balanceMicro:728_500_000, todayMicro:28_500_000, elapsedMs:28_000};
  let state = remoteCounterState(next, initial, receivedAt);
  assert.equal(viewingCounters(state, receivedAt).session, 350_000);
  const halfway = receivedAt + COIN_CATCH_UP_MS / 2;
  let display = viewingCounters(state, halfway);
  assert.equal(display.session, 425_000);
  assert.equal(display.balance, first.balanceMicro);
  assert.equal(display.today, first.todayMicro);
  state = remoteCounterState(next, state, halfway);
  assert.equal(viewingCounters(state, halfway).session, display.session, 'a repeat snapshot must not restart the roll');
  display = viewingCounters(state, receivedAt + COIN_CATCH_UP_MS);
  assert.equal(display.session, next.sessionEarnedMicro);
  assert.equal(display.balance, first.balanceMicro);
  assert.equal(display.today, first.todayMicro);

  const reopened = remoteCounterState({...next, frozenTotals: state.frozenTotals}, null, halfway);
  assert.equal(viewingCounters(reopened, halfway).balance, first.balanceMicro);
  const paused = remoteCounterState({...next, running:false}, state, receivedAt + COIN_CATCH_UP_MS);
  assert.equal(viewingCounters(paused, receivedAt + COIN_CATCH_UP_MS).balance, next.balanceMicro);
  assert.equal(viewingCounters(paused, receivedAt + COIN_CATCH_UP_MS).today, next.todayMicro);
  const resumed = remoteCounterState(next, paused, receivedAt + 5000);
  assert.equal(viewingCounters(resumed, receivedAt + 6000).balance, next.balanceMicro);
});

test('the display clock ticks between snapshots without jumping on receipt and freezes on pause',()=>{
  const first = {sessionId:'one', running:true, sessionEarnedMicro:350_000, elapsedMs:23_000};
  let state = remoteCounterState(first, null, base);
  assert.equal(viewingCounters(state, base+1000).elapsedMs, 24_000);
  assert.equal(viewingCounters(state, base+2000).elapsedMs, 25_000);
  const next = {...first, elapsedMs:28_000};
  state = remoteCounterState(next, state, base+2000);
  assert.equal(viewingCounters(state, base+2000).elapsedMs, 25_000);
  const followingSecond = viewingCounters(state, base+3000).elapsedMs;
  assert.ok(followingSecond >= 26_000 && followingSecond < 27_000);
  assert.ok(viewingCounters(state, base+30_000).elapsedMs < 36_000);
  state = remoteCounterState({...next, running:false}, state, base+5000);
  assert.equal(viewingCounters(state, base+10_000).elapsedMs, 28_000);
});

test('demo account totals remain fixed across saves and update on stop',()=>{
  const start = update(ready(), {type:'start'}, base);
  const running = settle(JSON.parse(JSON.stringify(start)), base+36_000);
  assert.equal(viewingCounters(running, base+36_000).session, MICRO);
  assert.equal(viewingCounters(running, base+36_000).balance, 0);
  assert.equal(viewingCounters(running, base+36_000).today, 0);
  const stopped = update(running, {type:'stop'}, base+36_000);
  assert.equal(viewingCounters(stopped, base+36_000).balance, MICRO);
  assert.equal(viewingCounters(stopped, base+36_000).today, MICRO);
});

test('pause and late responses preserve the confirmed total until a new session starts',()=>{
  const initial = remoteCounterState({sessionId:'one', running:true, sessionEarnedMicro:820_000});
  const paused = remoteCounterState({...initial, running:false, sessionEarnedMicro:810_000}, initial);
  assert.equal(sessionMicro(paused, base), 820_000);
  assert.equal(sessionMicro(paused, base+60000), 820_000);
  const resumed = remoteCounterState({...paused, running:true}, paused);
  assert.equal(sessionMicro(resumed, base+60000), 820_000);
  const restarted = remoteCounterState({sessionId:'two', running:true, sessionEarnedMicro:0}, resumed);
  assert.equal(sessionMicro(restarted, base+60000), 0);
});

test('the first credit rolls in from zero when a waiting session becomes active',()=>{
  const waiting = remoteCounterState({auth:'ready',sessionId:'one',armed:true,running:false,sessionEarnedMicro:0},null,base);
  const active = remoteCounterState({...waiting,running:true,sessionEarnedMicro:50_000},waiting,base+1000);
  assert.equal(sessionMicro(active,base+1000),0);
  assert.equal(sessionAmount(sessionMicro(active,base+1220)),'0,01');
  assert.equal(sessionMicro(active,base+2100),50_000);
});

test('a new session with a credit in its start response animates without replaying on reopen',()=>{
  const previous = remoteCounterState({auth:'ready',sessionId:'one',running:false,sessionEarnedMicro:50_000},null,base);
  const snapshot = {auth:'ready',sessionId:'two',running:true,sessionEarnedMicro:10_000};
  const started = remoteCounterState(snapshot,previous,base+1000);
  assert.equal(sessionMicro(started,base+1000),0);
  assert.equal(sessionMicro(started,base+1220),10_000);
  const reopened = remoteCounterState(snapshot,null,base+2000);
  assert.equal(sessionMicro(reopened,base+2000),10_000);
});

test('a stopped counter rolls from the last displayed amount to the already committed total',()=>{
  const first = remoteCounterState({sessionId:'one',running:true,sessionEarnedMicro:440_000},null,base);
  const rolling = remoteCounterState({...first,sessionEarnedMicro:590_000},first,base+5000);
  const stopped = remoteCounterState({...rolling,running:false,reason:'stopped'},rolling,base+5000);
  assert.equal(stopped.sessionEarnedMicro,590_000);
  assert.equal(sessionMicro(stopped,base+5000),440_000);
  const repeated = remoteCounterState({...stopped},stopped,base+5250);
  assert.equal(sessionMicro(repeated,base+5250),515_000);
  assert.equal(sessionMicro(repeated,base+5500),590_000);
  assert.equal(sessionMicro(repeated,base+9000),590_000);
});

test('a delayed snapshot or an old freeze cannot roll back the balance after restarting',()=>{
  const totals = {auth:'ready', balanceMicro:5_150_000, todayMicro:150_000};
  const stopped = remoteCounterState({...totals, sessionId:'old', settledAt:base, sessionEarnedMicro:150_000, running:false});
  const started = remoteCounterState({
    ...totals, sessionId:'new', settledAt:base+1, sessionEarnedMicro:0, running:true,
    frozenTotals:{sessionId:'new',balanceMicro:5_040_000,todayMicro:40_000}
  }, stopped);
  assert.equal(viewingCounters(started, base+1).balance, totals.balanceMicro);
  assert.equal(viewingCounters(started, base+1).today, totals.todayMicro);
  const stale = {...stopped, settledAt:base-1, balanceMicro:5_040_000};
  assert.equal(remoteCounterState(stale, started), started);
  const spend = remoteCounterState({...totals,balanceMicro:4_150_000,sessionId:'new',settledAt:base+2,sessionEarnedMicro:0,running:false}, started);
  assert.equal(viewingCounters(spend, base+2).balance, 4_150_000);
});

test('demo session history preserves earned coins and viewing time across stops and new sessions',()=>{
 let state=update(ready(),{type:'start'},base);
 state=update(state,{type:'stop'},base+360000);
 assert.equal(state.sessions.length,1);assert.equal(state.sessions[0].earnedMicro,10*MICRO);
 assert.equal(state.sessions[0].elapsedMs,360000);assert.equal(state.sessions[0].active,false);
 assert.equal(state.sessions[0].endedAt,base+360000);
 state=update(state,{type:'start'},base+400000);
 assert.equal(state.sessions.length,2);assert.equal(state.sessions[0].active,true);
 assert.equal(state.sessions[0].earnedMicro,0);assert.equal(state.sessions[1].earnedMicro,10*MICRO);
 state=settle(state,base+460000);
 assert.equal(state.sessions[0].earnedMicro,state.sessionEarnedMicro);
});
