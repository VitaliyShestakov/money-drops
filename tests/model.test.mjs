import {test} from 'node:test';
import assert from 'node:assert/strict';
import {initialState,update,settle,isAuto,rateMicro,MICRO,sessionTime,sessionMicro,sessionAmount,sessionMicroExact,remoteCounterState} from '../model.js';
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
