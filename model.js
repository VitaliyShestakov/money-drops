export const MICRO=1_000_000, RATE_MICRO=100*MICRO;
export const PLANS={free:{name:'Free',price:0,multiplier:1,automatic:false},auto:{name:'Авто',price:99,multiplier:1,automatic:true},boost:{name:'Буст',price:299,multiplier:2,automatic:true}};
export const SCENARIOS={
 twitch:{platform:'Twitch',title:'Трансляция идёт',reason:'Все условия выполнены',eligible:true},
 paused:{platform:'Twitch',title:'Видео на паузе',reason:'Продолжите просмотр',eligible:false},
 muted:{platform:'Twitch',title:'Звук выключен',reason:'Включите звук',eligible:false},
 hidden:{platform:'Twitch',title:'Вкладка неактивна',reason:'Вернитесь к видео',eligible:false},
 offline:{platform:'Twitch',title:'Нет соединения',reason:'Проверьте соединение',eligible:false}
};
export function initialState(now=Date.now()){
 return {version:2,currency:'WATCH_COIN',auth:'guest',channelSubscribed:false,plan:'free',planUntil:0,autoStart:true,scenario:'twitch',requested:false,running:false,
 balanceMicro:0,todayMicro:0,elapsedMs:0,sessionEarnedMicro:0,settledAt:now,carry:0,history:[],sessions:[],sessionEvents:[],sessionId:null};
}
export function planInfo(state,now=Date.now()){return state.plan!=='free'&&state.planUntil>now?PLANS[state.plan]||PLANS.free:PLANS.free;}
export function isAuto(state,now=Date.now()){return planInfo(state,now).automatic;}
export function rateMicro(state,now=Date.now()){return state.remote?state.serverRateMicro||0:RATE_MICRO*planInfo(state,now).multiplier;}
export function settle(state,now=Date.now()){
 const next=structuredClone(state),end=state.plan!=='free'?Math.min(now,state.planUntil):now;
 if(state.running&&end>state.settledAt){const elapsed=end-state.settledAt,numerator=state.carry+elapsed*rateMicro(state,state.settledAt),earned=Math.floor(numerator/3_600_000);next.carry=numerator%3_600_000;next.balanceMicro+=earned;next.todayMicro+=earned;next.sessionEarnedMicro+=earned;next.elapsedMs+=elapsed;}
 next.settledAt=now;
 if(next.plan!=='free'&&next.planUntil<=now){next.plan='free';next.requested=false;}
 next.running=next.auth==='ready'&&SCENARIOS[next.scenario].eligible&&(next.requested||(isAuto(next,now)&&next.autoStart));
 if(next.running&&!next.sessionId){next.sessionId=`session-${now}`;next.sessionStartedAt=now;}
 next.frozenTotals = freezeAccountTotals(next, state.frozenTotals);
 if(next.sessionId){
   const records=next.sessions||[],previous=records.find(row=>row.id===next.sessionId);
   const active=!!(next.requested||next.running);
   const record={id:next.sessionId,startedAt:previous?.startedAt??next.sessionStartedAt??now,endedAt:active?null:previous?.endedAt??now,active,elapsedMs:next.elapsedMs,earnedMicro:next.sessionEarnedMicro,rateMicro:next.elapsedMs>0?Math.round((next.sessionEarnedMicro*3_600_000+next.carry)/(next.elapsedMs*10_000))*10_000:null,channel:''};
   next.sessions=[record,...records.filter(row=>row.id!==record.id)];
 }
 return next;
}
export function update(state,action,now=Date.now()){
 const next=settle(state,now);
 switch(action.type){
 case 'login':next.auth='channel';break;
 case 'join':next.channelSubscribed=true;break;
 case 'verify':if(next.channelSubscribed)next.auth='ready';break;
 case 'start':
   if(!next.running){
     next.sessionId=`session-${now}`;
     next.sessionStartedAt=now;
     next.elapsedMs=0;
     next.sessionEarnedMicro=0;
     next.sessionEvents=[{kind:'started',at:now},...(next.sessionEvents||[])].slice(0,2);
   }
   next.requested=true;
   break;
 case 'stop':
   if(next.running)next.sessionEvents=[{kind:'stopped',at:now},...(next.sessionEvents||[])].slice(0,2);
   next.requested=false;
   if(isAuto(next,now))next.autoStart=false;
   break;
 case 'scenario':if(SCENARIOS[action.value]){next.scenario=action.value;if(!SCENARIOS[action.value].eligible)next.requested=false;}break;
 case 'autostart':next.autoStart=action.value;if(!action.value)next.requested=false;break;
 case 'reset':return initialState(now);
 default:break;
 }
 return settle(next,now);
}
export function sessionTime(ms){const seconds=Math.floor(ms/1000);return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');}
function sessionEarned(state){return state.sessionEarnedMicro||0;}

export const COIN_CATCH_UP_MS = 2200;
const STOP_CATCH_UP_MS = 500;
// Allow the local timer to bridge a heartbeat and a popup refresh.
const CLOCK_LEAD_MS = 7000;

export function freezeAccountTotals(state, previous) {
  if (!state.running) return undefined;
  if (previous && previous.sessionId === state.sessionId) return previous;
  return { sessionId: state.sessionId, balanceMicro: state.balanceMicro ?? 0, todayMicro: state.todayMicro ?? 0 };
}

export function remoteCounterState(next, previous, now = Date.now()) {
  if (previous?.remote && next.auth === 'ready' && previous.auth === 'ready' && next.settledAt < previous.settledAt) return previous;
  const sameSession = previous?.remote && previous.sessionId === next.sessionId;
  // Confirmed earnings cannot decrease within a session, even if an older response arrives late.
  const earned = sameSession ? Math.max(previous.sessionEarnedMicro, next.sessionEarnedMicro) : next.sessionEarnedMicro;
  const nextState = { ...next, remote: true, sessionEarnedMicro: earned, displayCoins: undefined };
  const continued = sameSession && previous.running && next.running;
  const frozen = freezeAccountTotals(next, continued ? previous.frozenTotals ?? next.frozenTotals : next.frozenTotals);
  const shown = previous?.running ? previous.frozenTotals ?? previous : previous;
  if (frozen && previous?.auth === 'ready') {
    // A worker can have sampled the start before the popup received the previous stop.
    // Retain the last shown totals when the newer snapshot confirms they still exist.
    nextState.frozenTotals = {
      ...frozen,
      balanceMicro: next.balanceMicro >= shown.balanceMicro ? Math.max(frozen.balanceMicro, shown.balanceMicro) : frozen.balanceMicro,
      todayMicro: next.todayMicro >= shown.todayMicro ? Math.max(frozen.todayMicro, shown.todayMicro) : frozen.todayMicro
    };
  } else nextState.frozenTotals = frozen;
  const clockMs = continued ? displayElapsed(previous, now) : next.elapsedMs ?? 0;
  nextState.displayClock = { at: now, ms: clockMs, speed: continued && next.elapsedMs - clockMs > 1000 ? 1.15 : 1 };
  if (sameSession && !next.running && next.reason === 'stopped') {
    const shown = sessionMicro(previous, now);
    if (shown < earned) {
      // Finish showing coins already committed before the stop transaction.
      nextState.displayCoins = previous.reason === 'stopped' && earned === previous.sessionEarnedMicro
        ? previous.displayCoins
        : { at: now, session: shown, duration: STOP_CATCH_UP_MS };
    }
    return nextState;
  }
  if (!next.running) return nextState;
  if (continued && earned === previous.sessionEarnedMicro) {
    nextState.displayCoins = previous.displayCoins;
  } else {
    // A waiting session can become active in the same response as its first credit.
    // Start a newly observed session at zero, but show the total immediately on reopen.
    const newSessionWhileOpen = previous?.remote && previous.auth === 'ready' && next.sessionId;
    const shown = sameSession ? sessionMicro(previous, now) : newSessionWhileOpen ? 0 : earned;
    if (shown < earned) {
      const cent = MICRO / 100;
      const firstCredit = shown < cent && earned >= cent;
      const duration = firstCredit ? Math.min(COIN_CATCH_UP_MS, Math.floor(earned / cent) * 220) : undefined;
      nextState.displayCoins = { at: now, session: shown, duration };
    }
  }
  return nextState;
}
export function sessionMicro(state, now = state.settledAt) {
  if (state.remote) {
    const target = sessionEarned(state);
    const from = state.running || state.reason === 'stopped' ? state.displayCoins : null;
    if (!from) return target;
    const progress = Math.min(1, Math.max(0, (now - from.at) / (from.duration ?? COIN_CATCH_UP_MS)));
    return progress === 1 ? target : Math.floor(Math.min(target, from.session + (target - from.session) * progress));
  }
  const end = state.plan !== 'free' ? Math.min(now, state.planUntil) : now;
  const pendingMs = state.running ? Math.max(0, end - state.settledAt) : 0;
  return sessionEarned(state) + Math.floor((state.carry + pendingMs * rateMicro(state, state.settledAt)) / 3_600_000);
}

function displayElapsed(state, now) {
  const confirmed = state.elapsedMs ?? 0;
  if (!state.running) return confirmed;
  if (!state.remote) return confirmed + Math.max(0, Math.min(now, state.plan === 'free' ? now : state.planUntil) - state.settledAt);
  const clock = state.displayClock;
  if (!clock) return confirmed;
  return Math.min(clock.ms + Math.max(0, now - clock.at) * clock.speed, Math.max(clock.ms, confirmed + CLOCK_LEAD_MS));
}

export function viewingCounters(state, now = Date.now()) {
  const totals = state.running && state.frozenTotals ? state.frozenTotals : state;
  return {
    session: sessionMicro(state, now),
    balance: totals.balanceMicro ?? 0,
    today: totals.todayMicro ?? 0,
    elapsedMs: displayElapsed(state, now)
  };
}

export function sessionAmount(micro) {
  // Truncate the presentation, never round above server-confirmed coins.
  const hundredths = Math.floor(micro / (MICRO / 100));
  return `${Math.floor(hundredths / 100)},${String(hundredths % 100).padStart(2, '0')}`;
}
