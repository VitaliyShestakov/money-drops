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
 balanceMicro:0,todayMicro:0,elapsedMs:0,sessionEarnedMicro:0,settledAt:now,carry:0,history:[],sessionEvents:[],sessionId:null};
}
export function planInfo(state,now=Date.now()){return state.plan!=='free'&&state.planUntil>now?PLANS[state.plan]||PLANS.free:PLANS.free;}
export function isAuto(state,now=Date.now()){return planInfo(state,now).automatic;}
export function rateMicro(state,now=Date.now()){return state.remote?state.serverRateMicro||0:RATE_MICRO*planInfo(state,now).multiplier;}
export function settle(state,now=Date.now()){
 const next=structuredClone(state),end=state.plan!=='free'?Math.min(now,state.planUntil):now;
 if(state.running&&end>state.settledAt){const elapsed=end-state.settledAt,numerator=state.carry+elapsed*rateMicro(state,state.settledAt),earned=Math.floor(numerator/3_600_000);next.carry=numerator%3_600_000;next.balanceMicro+=earned;next.todayMicro+=earned;next.sessionEarnedMicro+=earned;next.elapsedMs+=elapsed;}
 next.settledAt=now;
 if(next.plan!=='free'&&next.planUntil<=now){next.plan='free';next.requested=false;}
 next.running=next.auth==='ready'&&SCENARIOS[next.scenario].eligible&&(next.requested||(isAuto(next,now)&&next.autoStart));return next;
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

// Keep a small display buffer across five-second heartbeat batches plus API polling.
// Fractional display positions prevent rounding each refresh from slowing the wheel.
export function remoteCounterState(next, previous, now = Date.now()) {
  const sameSession = previous?.remote && previous.sessionId === next.sessionId;
  // Confirmed earnings cannot decrease within a session, even if an older response arrives late.
  const target = sameSession ? Math.max(previous.sessionEarnedMicro, next.sessionEarnedMicro) : next.sessionEarnedMicro;
  const uninterrupted = sameSession && previous.running === next.running;
  const sameAmount = uninterrupted && previous.sessionEarnedMicro === target;
  return { ...next, remote: true, sessionEarnedMicro: target,
    displayAt: sameAmount ? previous.displayAt : now,
    displayFromMicro: sameAmount ? previous.displayFromMicro : sameSession ? sessionMicroExact(previous, now) : target
  };
}
export function sessionMicroExact(state, now = state.settledAt) {
  if (state.remote) {
    const target = state.sessionEarnedMicro;
    if (!state.running) return target;
    const from = Math.min(target, state.displayFromMicro ?? target);
    const progress = Math.max(0, Math.min(1, (now - (state.displayAt ?? now)) / 7000));
    return from + (target - from) * progress;
  }
  const end = state.plan !== 'free' ? Math.min(now, state.planUntil) : now;
  const pendingMs = state.running ? Math.max(0, end - state.settledAt) : 0;
  return sessionEarned(state) + Math.floor((state.carry + pendingMs * rateMicro(state, state.settledAt)) / 3_600_000);
}

export function sessionMicro(state, now = state.settledAt) {
  return Math.floor(sessionMicroExact(state, now));
}

export function sessionAmount(micro) {
  // Truncate the presentation, never round above server-confirmed coins.
  const hundredths = Math.floor(micro / (MICRO / 100));
  return `${Math.floor(hundredths / 100)},${String(hundredths % 100).padStart(2, '0')}`;
}
