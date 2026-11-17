export const MICRO = 1_000_000;
export const RATE_MICRO = 30_000;
export const MIN_WITHDRAW_MICRO = 10 * MICRO;
export const PLANS = {
  free: { name: 'Free', price: 0, multiplier: 1, automatic: false },
  auto: { name: 'Авто', price: 99, multiplier: 1, automatic: true },
  boost: { name: 'Буст', price: 299, multiplier: 2, automatic: true }
};
export const SCENARIOS = {
  twitch: { platform: 'Twitch', title: 'Трансляция идёт', reason: 'Все условия выполнены', eligible: true },
  youtube: { platform: 'YouTube', title: 'Видео воспроизводится', reason: 'Все условия выполнены', eligible: true },
  paused: { platform: 'Twitch', title: 'Видео на паузе', reason: 'Продолжите просмотр, чтобы получать бонусы', eligible: false },
  muted: { platform: 'Twitch', title: 'Звук выключен', reason: 'Включите звук в плеере', eligible: false },
  hidden: { platform: 'Twitch', title: 'Вкладка неактивна', reason: 'Вернитесь на вкладку с видео', eligible: false },
  offline: { platform: 'Twitch', title: 'Нет соединения', reason: 'Начисления продолжатся после подключения', eligible: false }
};

export function initialState(now = Date.now()) {
  return {
    version: 1, auth: 'guest', channelSubscribed: false, plan: 'free', planUntil: 0,
    autoStart: true, scenario: 'twitch', requested: false, running: false,
    balanceMicro: 12_480_000, reservedMicro: 0, todayMicro: 40_000,
    elapsedMs: 0, sessionEarnedMicro: 0, settledAt: now, carry: 0, withdrawals: [], sessionId: null,
    history: [
      { id: 'seed-twitch', type: 'earning', platform: 'Twitch', amountMicro: 40_000, at: now - 720_000 },
      { id: 'seed-youtube', type: 'earning', platform: 'YouTube', amountMicro: 80_000, at: now - 3_600_000 },
      { id: 'seed-balance', type: 'gift', amountMicro: 12_360_000, at: now - 86_400_000 }
    ]
  };
}

export function planInfo(state, now = Date.now()) {
  return state.plan !== 'free' && state.planUntil > now ? PLANS[state.plan] || PLANS.free : PLANS.free;
}
export function isAuto(state, now = Date.now()) { return planInfo(state, now).automatic; }
export function rateMicro(state, now = Date.now()) { return state.remote ? state.serverRateMicro || 0 : RATE_MICRO * planInfo(state, now).multiplier; }
function sessionEarned(state) {
  return state.sessionEarnedMicro ?? state.history.find(item => item.id === state.sessionId)?.amountMicro ?? Math.floor(state.elapsedMs * RATE_MICRO / 3_600_000);
}
export function settle(state, now = Date.now()) {
  // The demo accounts in integer micro-rubles, keeping fractional accrual between ticks.
  const next = structuredClone(state);
  next.sessionEarnedMicro = sessionEarned(state);
  const end = state.plan !== 'free' ? Math.min(now, state.planUntil) : now;
  if (state.running && end > state.settledAt) {
    const elapsed = end - state.settledAt;
    const numerator = state.carry + elapsed * rateMicro(state, state.settledAt);
    const earned = Math.floor(numerator / 3_600_000);
    next.carry = numerator % 3_600_000;
    next.balanceMicro += earned;
    next.todayMicro += earned;
    next.sessionEarnedMicro += earned;
    next.elapsedMs += elapsed;
    if (earned && next.sessionId) {
      let entry = next.history.find(item => item.id === next.sessionId);
      if (!entry) {
        entry = { id: next.sessionId, type: 'earning', platform: SCENARIOS[state.scenario].platform, amountMicro: 0, at: now };
        next.history.unshift(entry);
      }
      entry.amountMicro += earned;
    }
  }
  next.settledAt = now;
  if (next.plan !== 'free' && next.planUntil <= now) {
    next.plan = 'free'; next.requested = false;
  }
  next.running = next.auth === 'ready' && SCENARIOS[next.scenario].eligible &&
    (next.requested || (isAuto(next, now) && next.autoStart));
  return next;
}

export function update(state, action, now = Date.now()) {
  let next = settle(state, now);
  switch (action.type) {
    case 'login': next.auth = 'channel'; break;
    case 'join': next.channelSubscribed = true; break;
    case 'verify': if (next.channelSubscribed) next.auth = 'ready'; break;
    case 'start':
      if (!next.running) { next.sessionId = `session-${now}`; next.elapsedMs = 0; next.sessionEarnedMicro = 0; }
      next.requested = true;
      break;
    case 'stop': next.requested = false; if (isAuto(next, now)) next.autoStart = false; break;
    case 'scenario':
      if (SCENARIOS[action.value]) {
        next.scenario = action.value;
        if (!SCENARIOS[action.value].eligible) next.requested = false;
      }
      break;
    case 'subscribe':
      if (!PLANS[action.plan || 'auto']?.automatic) throw new Error('Этот тариф недоступен.');
      if (!next.sessionId) next.sessionId = `session-${now}`;
      next.plan = action.plan || 'auto'; next.planUntil = now + 30 * 86_400_000; next.autoStart = true;
      break;
    case 'autostart': next.autoStart = action.value; if (!action.value) next.requested = false; break;
    case 'withdraw': {
      if (!/^4100\d{7,16}$/.test(action.wallet ?? '')) throw new Error('Укажите кошелёк ЮMoney: от 11 до 20 цифр, начинается с 4100.');
      if (next.balanceMicro < MIN_WITHDRAW_MICRO) throw new Error('Для вывода нужно накопить минимум 10 ₽.');
      if (next.withdrawals.some(w => now - w.at < 30 * 86_400_000)) throw new Error('Заявку можно создать один раз за 30 дней.');
      const withdrawal = { id: `withdraw-${now}`, amountMicro: next.balanceMicro, wallet: action.wallet, at: now, status: 'pending' };
      next.reservedMicro += withdrawal.amountMicro;
      next.balanceMicro = 0;
      next.withdrawals.unshift(withdrawal);
      next.history.unshift({ ...withdrawal, type: 'withdrawal' });
      break;
    }
    case 'reset': return initialState(now);
    default: break;
  }
  return settle(next, now);
}

export function sessionTime(ms) {
  const seconds = Math.floor(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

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
  return `${Math.floor(micro / MICRO)},${String(micro % MICRO).padStart(6, '0')}`;
}
