import { liveBlockReason, needsManualStart, viewingStatus } from './toolbar.js';
import { environment, setEnvironment, remote } from './client.js';
import { BUILD_ENV } from './runtime-config.js';
import { initialState, update, settle, isAuto, planInfo, rateMicro, PLANS, SCENARIOS, MICRO, COIN_CATCH_UP_MS, sessionTime, sessionAmount, viewingCounters, remoteCounterState } from './model.js';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const extension = location.protocol === 'chrome-extension:';
if (!extension) document.documentElement.dataset.preview = 'true';
const KEY = 'money-drops-coins-demo-v2';
const productionBuild = BUILD_ENV === 'production';
const backendMode = await environment() !== 'demo';
let serverConfig = {}, refreshing = false, refreshPending = false;
let sessionAction = null, accountRevision = 0;
let state, screen = 'home', writeQueue = Promise.resolve(), notificationTimer;
let counterTimer, sessionTransfer;
let channelData = null, channelLoading = false, channelError = '', channelRetryAt = 0, channelFailures = 0;
const CHANNEL_PREFS_KEY = `money-drops-channels-${BUILD_ENV}-${backendMode ? 'remote' : 'demo'}`;
let channelQuery = '', channelFilter = 'all', channelSort = 'rate', channelFavorites = new Set(), channelPreferenceWrites = Promise.resolve();
let historyQuery = '', historySort = 'recent';
let historyPage, historyRequest = 0, historySearchTimer;
const historySorts = { recent: 'Сначала новые', earned: 'По баллам', rate: 'По ставке' };
const screens = { home: 'Главная', channels: 'Каналы', history: 'История', settings: 'Настройки' };
const factor = value => Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const baseRate = () => backendMode ? (state.serverBaseRateMicro ?? 0) : rateMicro(state) / planInfo(state).multiplier;
const combinedMultiplier = () => backendMode ? (state.rewardMultiplier ?? planInfo(state).multiplier) : planInfo(state).multiplier;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const money = value => (Math.floor(value / (MICRO / 100)) / 100).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateMoney = (value, minimumFractionDigits = 2) => (value / MICRO).toLocaleString('ru-RU', { minimumFractionDigits, maximumFractionDigits: 6 });
const pointPlural = new Intl.PluralRules('ru-RU');
const pointUnit = value => ({ one: 'балл', few: 'балла', many: 'баллов', other: 'балла' })[pointPlural.select(Number(value.replace(',', '.')))];
const boostRateMicro = () => baseRate() > 0 ? Math.floor(baseRate() * PLANS.boost.multiplier * Math.round((backendMode ? state.channelMultiplier ?? 1 : 1) * 1000) / 1000) : rateMicro(state) * 2;
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  settings: '<path d="m9 3-1 3-3 1v3l-2 2 2 2v3l3 1 1 3h6l1-3 3-1v-3l2-2-2-2V7l-3-1-1-3z"/><circle cx="12" cy="12" r="3"/>',
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>', back: '<path d="m14 5-7 7 7 7M7 12h13"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>', check: '<path d="m5 12 4 4L19 6"/>',
  play: '<path d="m8 4 12 8-12 8z"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  screenPlay: '<rect x="2.5" y="4.5" width="19" height="15" rx="4"/><path d="m10 9 5 3-5 3Z" fill="currentColor" stroke="none"/>',
  spark: '<path d="M12 0c1.8 7.8 4.2 10.2 12 12-7.8 1.8-10.2 4.2-12 12C10.2 16.2 7.8 13.8 0 12 7.8 10.2 10.2 7.8 12 0Z" fill="currentColor" stroke="none"/>',
  bolt: '<path d="m14 2-3 8h8L9 22l2-9H4z"/>',
  coins: '<circle cx="12" cy="12" r="9" fill="currentColor" fill-opacity=".12"/><path d="m12 6 4 6-4 6-4-6Z" fill="currentColor" stroke="none"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  headphones: '<path d="M3 14v-3a9 9 0 0 1 18 0v3"/><rect x="3" y="12" width="4" height="8" rx="2"/><rect x="17" y="12" width="4" height="8" rx="2"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  video: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>',
  telegram: '<path d="m22 2-7 20-4-9-9-4 20-7Z"/><path d="M22 2 11 13"/>',
  twitch: '<path d="M5 2H2v16h5v4l4-4h6l5-5V2H5Z"/><path d="M9 6v6M16 6v6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
  trend: '<path d="m3 17 7-7 4 4 7-7m-6 0h6v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  refresh: '<path d="M20 7a9 9 0 1 0 1 9M20 2v6h-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5Zm-9 9 9 5 9-5M3 16l9 5 9-5"/>',
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3m6 0h4"/>',
  logout: '<path d="M10 17 15 12 10 7M15 12H3m8-8h7a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-7"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/>'
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
const logo = '<img class="brand-icon" src="assets/icon.svg" width="34" height="34" alt="">';

async function read() {
  try {
    const stored = extension ? (await chrome.storage.local.get(KEY))[KEY] : JSON.parse(localStorage.getItem(KEY) || 'null');
    if (stored?.version === 2 && !SCENARIOS[stored.scenario]) stored.scenario = 'twitch';
    return stored?.version === 2 && SCENARIOS[stored.scenario] && Array.isArray(stored.history) ? stored : initialState();
  } catch { return initialState(); }
}
function save() {
  if (backendMode) return Promise.resolve();
  const snapshot = structuredClone(state);
  writeQueue = writeQueue.catch(() => {}).then(async () => {
    try {
      if (extension) await chrome.storage.local.set({ [KEY]: snapshot });
      else localStorage.setItem(KEY, JSON.stringify(snapshot));
    } catch { notify('Не удалось сохранить демо. Проверьте доступность хранилища.'); }
  });
  return writeQueue;
}
function notify(message) {
  const container = document.querySelector('#notifications');
  container.textContent = message;
  container.classList.add('visible');
  clearTimeout(notificationTimer);
  notificationTimer = setTimeout(() => container.classList.remove('visible'), 4000);
}
async function dispatch(action) {
  if (sessionAction) return;
  if (['start', 'reset', 'stop'].includes(action.type)) clearSessionTransfer();
  const stoppingId = action.type === 'stop' ? state.sessionId : null;
  if (backendMode && action.type === 'login') accountRevision++;
  const changesSession = backendMode && ['start', 'stop', 'autostart', 'reset'].includes(action.type);
  if (changesSession) {
    sessionAction = action.type;
    accountRevision++;
    render();
  }
  try {
    if (backendMode) {
      if (action.type === 'login') { await remote('login'); state = { ...state, auth: 'channel' }; }
      else if (action.type === 'verify') {
        const result = await remote('poll');
        if (result.status === 'ready') applyRemote(await remote('state'));
        else { notify('Завершите проверку подписок в боте MoneyDrops.'); return; }
      }
      else if (action.type === 'reset') { await remote('logout'); state = guestRemote(); }
      else if (['start','stop','autostart'].includes(action.type)) {
        const value = action.type === 'autostart' ? { value: action.value }
          : action.type === 'stop' ? { sessionId: state.sessionId } : {};
        applyRemote(await remote(action.type, value));
      }
    } else state = update(state, action);
    if (stoppingId && state.sessionId === stoppingId && screen === 'home' && !reducedMotion.matches && !document.hidden) {
      const saved = state.sessions?.find(row => row.id === stoppingId && !row.active);
      if (saved && saved.earnedMicro === state.sessionEarnedMicro) sessionTransfer = { id: saved.id, amount: sessionAmount(saved.earnedMicro) };
    }
  } finally {
    if (changesSession) {
      sessionAction = null;
      render();
      if (refreshPending) {
        refreshPending = false;
        void refreshRemote();
      }
    }
  }
  clearTimeout(notificationTimer);
  document.querySelector('#notifications').classList.remove('visible');
  if (!changesSession) render();
  await save();
}
function go(next) {
  if (next !== 'home') clearSessionTransfer();
  screen = next;
  render();
  document.querySelector('main')?.scrollTo(0, 0);
  if (next === 'channels') void loadChannels();
  if (next === 'history') void loadHistory();
}
function environmentBadge() {
  return productionBuild ? '<span class="demo-label"><span></span>Prod</span>' : `<button class="demo-label" data-action="environment" title="Переключить окружение" aria-label="Переключить окружение"><span></span>${backendMode ? 'Dev' : 'Демо'}</button>`;
}
function viewerProfile() {
  const name = state.profile?.name?.trim() || 'Участник';
  const initials = Array.from(name.split(/\s+/).slice(0, 2), part => Array.from(part)[0]).join('').toLocaleUpperCase('ru-RU');
  return { name, initials, plan: planInfo(state).name };
}
function userBadge({ name, initials, plan } = viewerProfile()) {
  return `<div class="user-badge" role="group" aria-label="${escape(name)}, тариф ${escape(plan)}" title="${escape(name)} · Тариф ${escape(plan)}"><span class="user-avatar" aria-hidden="true">${escape(initials)}</span><span class="user-plan">${escape(plan)}</span></div>`;
}
function header() {
  const home = screen === 'home';
  const title = home ? 'money<span class="brand-light">drops</span>' : ({ channels: 'Бонусные каналы', history: 'История сессий' })[screen] ?? screens[screen];
  const leading = home ? logo : `<button type="button" class="icon-button app-back" data-screen="home" aria-label="На главную">${icon('back')}</button>`;
  return `<header class="app-header">
    <div class="page-heading${home ? ' brand' : ''}">${leading}<h1>${title}</h1></div>
    <div class="header-actions">
      ${home ? `<a class="twitch-shortcut" href="https://www.twitch.tv/" target="_blank" rel="noopener noreferrer" title="Открыть главную Twitch" aria-label="Открыть главную Twitch">${icon('twitch')}<span>Twitch</span></a>` : ''}
      ${environmentBadge()}
      ${screen === 'settings' ? '' : userBadge()}
    </div>
  </header>`;
}
function nav() {
  return `<nav class="bottom-nav" aria-label="Основная навигация">${Object.entries(screens).map(([key, title]) => `<button data-screen="${key}" ${screen === key ? 'aria-current="page"' : ''}>${icon(key === 'channels' ? 'twitch' : key)}<span>${title}</span>${screen === key ? '<i></i>' : ''}</button>`).join('')}</nav>`;
}
const eventTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const eventDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });

function historyDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds} сек`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} мин ${seconds % 60} сек`;
  return `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`;
}
function sessionRate(row) {
  if (row.rateMicro !== undefined) return row.rateMicro;
  return row.elapsedMs > 0 ? Math.round(row.earnedMicro * 3_600_000 / (row.elapsedMs * 10_000)) * 10_000 : null;
}
function localHistoryMatches(row) {
  const query = historyQuery.trim().replace(/^@/, '').toLowerCase();
  return (row.channel || '').toLowerCase().includes(query);
}
function sessionTile(row, showDate = false) {
  const start = new Date(row.startedAt), end = new Date(row.endedAt);
  if (!Number.isFinite(start.getTime())) return '';
  const clocks = row.active || !row.endedAt || !Number.isFinite(end.getTime()) ? eventTime.format(start) : `${eventTime.format(start)}–${eventTime.format(end)}`;
  const current = row.active && row.id === state.sessionId ? viewingCounters(state) : null;
  const duration = historyDuration(current?.elapsedMs ?? row.elapsedMs);
  const amount = sessionAmount(current?.session ?? row.earnedMicro);
  const rate = sessionRate(row);
  return `<li class="session-entry${row.active ? ' is-current' : ''}" data-session-id="${escape(row.id)}">
    <span class="entry-icon">${icon('twitch')}</span>
    <div class="entry-description">
      <strong class="entry-title" title="${escape(row.channel || 'Twitch')}">${escape(row.channel || 'Twitch')}</strong>
      ${showDate ? `<span class="entry-date">${eventDate.format(start)}</span>` : ''}
      <span class="entry-meta"><time datetime="${start.toISOString()}">${clocks}</time><span aria-hidden="true">·</span><span>${duration}</span></span>
    </div>
    <div class="entry-values"><strong class="entry-amount coin-amount">+${amount}${icon('coins')}<span class="session-value-a11y"> ${pointUnit(amount)}</span></strong>
      ${rate !== null ? `<span class="entry-rate" title="Средняя ставка">${rateMoney(rate, 0)} баллов/ч</span>` : ''}</div>
  </li>`;
}
function currentHistoryRows() {
  return (state.sessions ?? []).filter(row => row.active && localHistoryMatches(row));
}
function completedHistoryRows() {
  if (backendMode && !historyPage?.recentOnly) return historyPage?.sessions ?? [];
  const score = { recent: row => row.startedAt, rate: row => sessionRate(row) ?? 0, earned: row => row.earnedMicro }[historySort];
  return (state.sessions ?? []).filter(row => !row.active && localHistoryMatches(row)).sort((a, b) => score(b) - score(a) || b.startedAt - a.startedAt);
}
function historyGroups(rows) {
  if (!rows.length) return '';
  if (historySort !== 'recent') return `<ol class="history-list history-group">${rows.map(row => sessionTile(row, true)).join('')}</ol>`;
  const groups = new Map();
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  for (const row of rows) {
    const day = new Date(row.startedAt).setHours(0, 0, 0, 0);
    if (!Number.isFinite(day)) continue;
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(row);
  }
  return [...groups].map(([day, sessions]) => {
    const title = day === today.getTime() ? 'Сегодня' : day === yesterday.getTime() ? 'Вчера' : eventDate.format(day);
    return `<section class="history-group"><h2 class="history-group-title">${title}</h2><ol class="history-list">${sessions.map(row => sessionTile(row)).join('')}</ol></section>`;
  }).join('');
}
function historyScreen() {
  const active = currentHistoryRows();
  const completed = completedHistoryRows();
  const { loading, error, nextCursor } = historyPage ?? {};
  const options = Object.entries(historySorts).map(([key, label]) => `<option value="${key}"${key === historySort ? ' selected' : ''}>${label}</option>`).join('');
  let results;
  if (active.length || completed.length) {
    const retry = error && !nextCursor ? '<button class="channel-empty-action history-more" data-action="reload-history">Повторить</button>' : '';
    results = `<section class="history-group history-current" ${active.length ? '' : 'hidden'}><h2 class="history-group-title">Текущая сессия</h2>
      <ol class="history-list history-live">${active.map(row => sessionTile(row, true)).join('')}</ol></section>
      ${historyGroups(completed)}
      ${error ? '<p class="history-notice" role="status">Не удалось обновить историю.</p>' : ''}
      ${retry}
      ${nextCursor ? `<button id="history-more" class="channel-empty-action history-more" data-action="history-more" ${loading ? 'disabled' : ''}>${loading ? 'Загружаем…' : error ? 'Повторить' : 'Загрузить ещё'}</button>` : ''}`;
  } else if (loading) {
    results = `<div class="channel-skeletons" role="status" aria-label="Загружаем историю">${'<div class="channel-skeleton"></div>'.repeat(3)}</div>`;
  } else if (error) {
    results = channelEmpty('refresh', 'История не загрузилась', 'Проверьте соединение и попробуйте ещё раз.', 'reload-history', 'Повторить');
  } else if (historyQuery.trim()) {
    results = channelEmpty('search', 'Сессии не найдены', 'Попробуйте другое название канала.', 'clear-history-search', 'Очистить поиск');
  } else {
    results = channelEmpty('history', 'Пока нет сессий', 'Здесь появятся ваши просмотры и начисления.');
  }
  return `<div class="channel-tools">
    <div class="channel-search-row">
      <div class="channel-search">${icon('search')}<input id="history-search" type="search" placeholder="Найти по каналу" aria-label="Найти сессию по каналу" value="${escape(historyQuery)}" maxlength="80" autocomplete="off" spellcheck="false">${historyQuery ? `<button id="history-clear" class="channel-search-clear" data-action="clear-history-search" aria-label="Очистить поиск">${icon('close')}</button>` : ''}</div>
      <div class="channel-sort history-sort"><select id="history-sort" aria-label="Сортировка истории">${options}</select>${icon('chevron')}</div>
    </div>
  </div>
  <div class="channel-results history-results" aria-busy="${!!loading}">${results}</div>`;
}
function refreshLiveHistory() {
  if (screen !== 'history') return;
  const list = app.querySelector('.history-live');
  const active = currentHistoryRows();
  if (Boolean(list?.children.length) !== Boolean(active.length)) render();
  else if (active.length && list) list.innerHTML = active.map(row => sessionTile(row, true)).join('');
}
async function loadHistory(append = false) {
  clearTimeout(historySearchTimer);
  if (append && (!historyPage?.nextCursor || historyPage.loading)) return;
  const request = ++historyRequest;
  if (!append) historyPage = { sessions: [], nextCursor: null, recentOnly: historyPage?.recentOnly };
  if (!backendMode || state.auth !== 'ready') {
    if (screen === 'history') render();
    return;
  }

  const params = new URLSearchParams({ sort: historySort, q: historyQuery });
  if (append) params.set('after', historyPage.nextCursor);
  historyPage.loading = true;
  historyPage.error = '';
  if (screen === 'history') render();
  try {
    const result = await remote('session-history', { query: params.toString() });
    if (request !== historyRequest) return;
    historyPage.sessions = [...historyPage.sessions, ...result.sessions];
    historyPage.nextCursor = result.nextCursor;
    historyPage.recentOnly = false;
  } catch (error) {
    if (request !== historyRequest || handleSubscriptionError(error)) return;
    const missingCommand = error.message === 'Неизвестная команда.';
    if (missingCommand || error.status === 404) {
      historyPage.recentOnly = true;
      historyPage.nextCursor = null;
    } else historyPage.error = true;
  } finally {
    if (request === historyRequest) {
      historyPage.loading = false;
      if (screen === 'history') render();
    }
  }
}

function balanceMarkup(value) {
  const [whole, fraction] = value.split(',');
  return `${whole}<span class="balance-fraction">,${fraction}</span>`;
}

function sessionAutostart() {
  const available = isAuto(state);
  const label = available ? 'Автозапуск' : 'Автозапуск доступен по подписке «Авто»';
  const attributes = available
    ? `data-action="toggle-auto" role="switch" aria-checked="${!!state.autoStart}"`
    : 'data-action="autostart-plans" aria-haspopup="dialog"';
  return `<button type="button" class="session-autostart" ${attributes} aria-label="${label}" title="${label}">
    <span class="session-autostart-track" aria-hidden="true"><span>${available ? '' : icon('lock')}</span></span>
  </button>`;
}
function home() {
  const totals = viewingCounters(state);
  const scenario = SCENARIOS[state.scenario];
  const viewing = backendMode ? state.media : null;
  const twitchAuthRequired = backendMode && !!viewing && viewing.twitchAuthenticated !== true;
  const active = state.running && !twitchAuthRequired;
  const channelLabel = viewing?.creator ? `Twitch · ${viewing.creator}` : 'Twitch';

  const nonLiveReason = liveBlockReason(viewing);
  const sessionStarted = backendMode ? state.armed : active;
  const playing = backendMode ? !!viewing?.playing : !['paused','offline'].includes(state.scenario);
  const visible = backendMode ? !!(viewing?.visible && viewing?.focused) : state.scenario !== 'hidden';
  const audible = backendMode ? !!viewing?.audible : state.scenario !== 'muted';
  const startRequired = backendMode ? needsManualStart(state, viewing) : !active && !(isAuto(state) && state.autoStart) && !state.serverError && scenario.eligible;
  let status = { kind: 'idle', title: 'Не запущено', reason: 'Проверьте условия просмотра' };
  const paused = reason => ({ kind: 'paused', title: 'Пауза', reason });
  if (state.serverError) status = { kind: 'error', title: 'Нет связи с сервером' };
  else if (twitchAuthRequired) status = { kind: 'error', title: 'Войдите в Twitch' };
  else if (state.otherInstallation) status = paused('Сессия на другом устройстве');
  else if (nonLiveReason) status = paused(nonLiveReason);
  else if (startRequired) status = { kind: 'ready', title: 'Нажмите «Копить баллы»' };
  else if (sessionStarted || !backendMode) {
    if (backendMode && !viewing) status = paused('Откройте Twitch');
    else if (!backendMode && state.scenario === 'offline') status = { kind: 'error', title: 'Нет соединения' };
    else if (!playing) status = paused('Видео на паузе');
    else if (!visible) status = paused('Вкладка неактивна');
    else if (!audible) status = paused('Выключен звук');
    else if (viewing?.seeking) status = paused('Перемотка видео');
    else if (active) status = { kind: 'ok', title: 'Начисления идут' };
    else if (sessionStarted) status = paused('Подтверждаем просмотр');
  }
  if (backendMode) status = viewingStatus(state, viewing);
  const unknown = !!state.serverError || (backendMode ? !viewing : state.scenario === 'offline');
  const videoReady = playing && !nonLiveReason && !viewing?.seeking;
  const videoLabel = nonLiveReason ? 'Не эфир' : viewing?.seeking ? 'Перемотка' : playing ? 'Видео идёт' : 'На паузе';
  const checks = [
    ['video', videoReady, unknown ? (backendMode && !viewing && !state.serverError ? 'Нет видео' : 'Нет данных') : videoLabel,
      unknown ? 'Видео: ожидаем данные о прямом эфире' : nonLiveReason || (viewing?.seeking ? 'Видео: перемотка' : playing ? 'Видео: прямой эфир воспроизводится' : 'Видео: на паузе')],
    ['eye', visible, unknown ? 'Нет данных' : visible ? 'Активна' : 'Неактивна',
      unknown ? 'Вкладка: ожидаем данные' : visible ? 'Вкладка: активна' : 'Вкладка: вернитесь к трансляции'],
    ['headphones', audible, unknown ? 'Нет данных' : audible ? 'Звук есть' : 'Без звука',
      unknown ? 'Звук: ещё не проверен' : audible ? 'Звук: включён' : 'Звук: включите звук трансляции']
  ];
  const conditions = `<div class="conditions" aria-label="Условия просмотра">${checks.map(([symbol, ready, label, description]) => `<span class="condition condition-${unknown ? 'unknown' : ready ? 'ok' : 'warning'}" title="${escape(description)}" aria-label="${escape(description)}">${icon(symbol)}<span class="condition-label">${label}</span></span>`).join('')}</div>`;
  const blocked = backendMode ? (!!state.otherInstallation || (!sessionStarted && (!!nonLiveReason || twitchAuthRequired))) : !scenario.eligible;
  const sessionBusy = sessionAction === 'start' || sessionAction === 'stop';
  const sessionLabel = sessionBusy ? (sessionAction === 'start' ? 'Запускаем…' : 'Останавливаем…') : (sessionStarted ? 'Остановить' : 'Копить баллы');
  const multiplier = combinedMultiplier();
  const boosted = multiplier > 1 && rateMicro(state) > baseRate();

  return `
  <section class="viewing-status status-${status.kind}${backendMode && !viewing && status.kind === 'idle' ? ' status-disconnected' : ''}${twitchAuthRequired && !state.serverError ? ' status-auth-required' : ''}" role="status" aria-live="polite" aria-atomic="true">
    <div class="status-summary">
      <span class="status-dot" aria-hidden="true"></span>
      <div class="status-copy">
        <strong class="status-title" id="session-status-title">${status.title}</strong>
        ${status.reason ? `<span class="status-reason">${status.reason}</span>` : ''}
      </div>
      ${twitchAuthRequired && !state.serverError ? '<button class="twitch-login-button" data-action="twitch-login">Войти</button>' : ''}
    </div>
    ${conditions}
  </section>
  <section class="watch-card ${active ? 'is-running' : ''}" aria-label="Баллы активности и сессия">
    <div class="watch-stream">
      <span class="platform-icon">${icon('twitch')}</span>
      <strong class="viewing-creator" title="${escape(channelLabel)}">${escape(channelLabel)}</strong>
      <span class="small-badge">Тестовые</span>
      <span class="timer" aria-label="Время сессии">${sessionTime(state.elapsedMs)}</span>
    </div>
    <div class="watch-balance">
      <div class="balance-topline"><span class="watch-balance-label">Баллы активности</span>${planInfo(state) === PLANS.free ? `<button class="boost-offer" data-action="boost-info" aria-label="Увеличить ставку в 2 раза с Бустом" aria-haspopup="dialog">${icon('bolt')}<span>С Бустом</span><span class="boost-offer-factor">×2</span>${icon('chevron', 'boost-offer-arrow')}</button>` : ''}</div>
      <div class="watch-total">
        <div class="watch-balance-amount"><span class="balance-value">${balanceMarkup(money(totals.balance))}</span><span class="balance-emblem" aria-hidden="true">${icon('coins')}</span></div>
        <div class="watch-delta"><span class="gain-pill">${icon('trend')}+<span class="today-value">${money(totals.today)}</span></span><span>сегодня</span></div>
      </div>
      <dl class="watch-summary">
        <div class="watch-rate ${boosted ? 'is-boosted' : ''}">
          <dt class="metric-label">Ставка <button type="button" class="inline-info" data-action="rate-info" aria-label="Как рассчитывается ставка">${icon('info')}</button>${boosted ? `<span class="rate-multiplier" aria-label="Повышенная ставка ×${factor(multiplier)}" title="Повышенная ставка ×${factor(multiplier)}">${icon('bolt')}×${factor(multiplier)}</span>` : ''}</dt>
          <dd class="watch-rate-meta"><strong class="watch-rate-value"><span class="current-rate-value">${rateMoney(rateMicro(state))}</span></strong><small>баллов/ч</small></dd>
        </div>
        <div class="watch-earned">
          <dt class="metric-label">За сессию</dt>
          <dd class="watch-session-value"><strong class="session-counter coin-amount"><span><span aria-hidden="true">+</span><span class="session-number" aria-hidden="true"></span><span class="session-value-a11y"></span></span>${icon('coins')}</strong></dd>
        </div>
      </dl>
    </div>
    <div class="session-actions">
      <button class="primary-button session-button ${sessionStarted ? 'running-button' : ''}${startRequired ? ' needs-start' : ''}" data-action="${sessionStarted ? 'stop' : 'start'}" ${startRequired ? 'aria-describedby="session-status-title"' : ''} ${blocked || sessionAction ? 'disabled' : ''} ${sessionBusy ? 'aria-busy="true"' : ''}>${icon(sessionStarted ? 'stop' : 'play')} ${sessionLabel}</button>
      ${sessionAutostart()}
    </div>
  </section>
  <button class="upgrade-card telegram-card" data-action="telegram" aria-label="Потратить баллы — открывайте кейсы и получайте предметы"><span class="upgrade-symbol">${icon('telegram')}</span><span><strong>Потратить баллы</strong><span>Открывайте кейсы и получайте предметы</span></span><span class="telegram-card-arrow" aria-hidden="true">${icon('arrow')}</span></button>`;
}
function welcome() {
  const brandHeader = `<header class="welcome-header"><div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>${environmentBadge()}</header>`;
  if (state.auth === 'channel') {
    const steps = backendMode
      ? `<h1>Подтвердите вход</h1>
        <p>Подпишитесь по ссылкам в боте и нажмите «Проверить и войти».</p>
        <button class="primary-button" data-action="login">${icon('telegram')}Открыть бота</button>
        <button class="secondary-button" data-action="verify">${icon('check')}Я подтвердил вход</button>`
      : `<h1>Будем на связи</h1><p>Подпишитесь на канал Money Drops.<br>Там — обновления и всё о бонусах.</p>
        <div class="channel-card">${logo}<div><strong>Money Drops</strong><span>Официальный канал проекта</span></div><span class="verified-badge">${icon('check')}</span></div>
        <button class="${state.channelSubscribed ? 'secondary-button' : 'primary-button'}" data-action="join">${icon(state.channelSubscribed ? 'check' : 'telegram')}${state.channelSubscribed ? 'Вы подписаны' : 'Подписаться на канал'}</button>
        <button class="${state.channelSubscribed ? 'primary-button' : 'secondary-button'}" data-action="verify">${icon('check')}Проверить подписку</button>
        <p class="demo-footnote">В демо подписка имитируется.<br>Telegram не открывается.</p>`;
    return `${brandHeader}<main class="onboarding">
      <div class="step-label">ПОЧТИ ГОТОВО · ШАГ 2 ИЗ 2</div>
      <div class="telegram-art">${icon('telegram')}</div>${steps}
    </main><footer class="welcome-footer"><button class="text-link" data-action="reset-login">Вернуться назад</button></footer>`;
  }
  const footerText = backendMode ? state.serverError || 'Тестовые баллы' : 'Демо · начисления имитируются';
  return `<div class="welcome-screen">
    ${brandHeader}
    <main class="welcome">
      <div class="welcome-art" aria-hidden="true">
        <div class="welcome-orbit">
          <div class="welcome-drop"><img src="assets/icon.svg" alt="" width="89" height="89"></div>
          <span class="welcome-art-icon welcome-art-play">${icon('screenPlay')}</span>
          <span class="welcome-art-icon welcome-art-coin">${icon('coins')}</span>
          ${icon('spark', 'welcome-spark')}
          ${icon('spark', 'welcome-spark welcome-spark-small')}
        </div>
      </div>
      <h1>Любимый контент.<span>Баллы за просмотр.</span></h1>
      <p class="welcome-description${state.loginNotice ? ' welcome-notice' : ''}"${state.loginNotice ? ' role="alert"' : ''}>${state.loginNotice ? escape(state.loginNotice) : 'Смотрите эфиры на Twitch и следите за своим прогрессом.'}</p>
      <div class="welcome-action">
        <button class="welcome-login" type="button" data-action="login">
          ${icon('telegram')}<span>Войти через Telegram</span>${icon('arrow')}
        </button>
        <p>${backendMode ? 'Подтвердите вход в боте MoneyDrops' : 'В демо вход имитируется'}</p>
      </div>
    </main>
    <footer class="welcome-note">
      ${icon(state.serverError ? 'info' : 'coins')}<span>${escape(footerText)}</span>
    </footer>
  </div>`;
}
function channelRateLabel(multiplier) {
  return `<span class="channel-rate"><span class="channel-rate-number"><span class="channel-approx">≈</span> <strong class="bonus-channel-rate" data-multiplier="${multiplier}">${rateMoney(channelRate(multiplier), 0)}</strong></span> <span class="channel-rate-unit">баллов/ч</span></span>`;
}
function channelRow(channel, currentChannel, showRate = false) {
  const name = escape(channel.displayName), key = escape(channel.channel);
  const favorite = channelFavorites.has(channel.channel), current = currentChannel === channel.channel;
  return `<article class="channel-row${current ? ' is-current' : ''}">
    <a id="open-channel-${key}" class="bonus-channel-card" href="${escape(channel.url)}" target="_blank" rel="noopener noreferrer" aria-label="Открыть ${name} на Twitch">
      <span class="platform-icon">${icon('twitch')}</span>
      <span class="bonus-channel-details">
        <span class="channel-name"><strong title="${name}">${name}</strong>${current ? '<span class="channel-current">Смотрите</span>' : ''}</span>
        ${showRate ? `<span class="channel-reward">${channelRateLabel(channel.multiplier)} <span class="bonus-channel-factor">×${factor(channel.multiplier)}</span></span>` : ''}
      </span>
      <span class="channel-open">${icon('arrow')}</span>
    </a>
    <button id="favorite-${key}" class="channel-favorite" data-action="favorite-channel" data-channel="${key}" aria-pressed="${favorite}" aria-label="Избранное: ${name}" title="${favorite ? 'Убрать из избранного' : 'В избранное'}">${icon('star')}</button>
  </article>`;
}
function channelGroups(rows, currentChannel) {
  const groups = new Map();
  for (const channel of rows) {
    const group = groups.get(channel.multiplier) ?? [];
    group.push(channel);
    groups.set(channel.multiplier, group);
  }
  return [...groups].map(([multiplier, group]) => `<section class="bonus-channel-group">
    <h2 class="channel-group-heading">
      ${channelRateLabel(multiplier)}
      <span class="channel-group-factor"><span class="bonus-channel-factor">${icon('bolt')}×${factor(multiplier)}</span> к ставке</span>
    </h2>
    ${group.map(channel => channelRow(channel, currentChannel)).join('')}
  </section>`).join('');
}
function channelEmpty(symbol, title, description, action, label) {
  const button = action ? `<button class="channel-empty-action" data-action="${action}" ${action === 'reload-channels' && channelLoading ? 'disabled' : ''}>${label}</button>` : '';
  return `<section class="empty-state channel-empty channel-empty-${symbol}">
    <span class="channel-empty-icon">${icon(symbol)}</span>
    <h2>${title}</h2>
    <p>${escape(description)}</p>
    ${button}
  </section>`;
}
function channels() {
  const all = channelData?.channels || [];
  const query = channelQuery.trim().replace(/^@/, '').toLocaleLowerCase('ru-RU');
  const favorites = all.filter(channel => channelFavorites.has(channel.channel)).length;
  const rows = all.filter(channel => (channelFilter !== 'favorites' || channelFavorites.has(channel.channel)) && (!query || `${channel.displayName} ${channel.channel}`.toLocaleLowerCase('ru-RU').includes(query)))
    .sort((a, b) => (channelSort === 'rate' ? b.multiplier - a.multiplier : 0) || a.displayName.localeCompare(b.displayName, 'ru', { sensitivity: 'base', numeric: true }));
  const currentChannel = backendMode ? String(state.media?.contentKey || '').replace(/^\/|\/$/g, '').toLowerCase() : '';
  let content;
  if (channelLoading && !channelData && !channelError) content = `<div class="channel-skeletons" role="status" aria-label="Загружаем каналы">${'<div class="channel-skeleton"></div>'.repeat(3)}</div>`;
  else if (rows.length) content = channelSort === 'rate'
    ? `<div class="bonus-channel-list">${channelGroups(rows, currentChannel)}</div>`
    : `<div class="bonus-channel-list alphabetical">${rows.map(channel => channelRow(channel, currentChannel, true)).join('')}</div>`;
  else if (!all.length) content = channelError
    ? channelEmpty('refresh', 'Не удалось загрузить каналы', channelError, 'reload-channels', channelLoading ? 'Обновляем…' : 'Повторить')
    : channelEmpty('twitch', 'Скоро здесь будут каналы', 'За просмотр этих каналов будет начисляться больше баллов.');
  else if (channelFilter === 'favorites' && !favorites) content = channelEmpty('star', 'Пока нет избранных', 'Нажмите звёздочку рядом с каналом.', 'reset-channel-filters', 'Показать все каналы');
  else content = channelEmpty('search', 'Ничего не найдено', 'Попробуйте ввести другое название канала.', 'clear-channel-search', 'Очистить поиск');
  return `<div class="channel-tools">
    <div class="channel-search-row">
      <div class="channel-search">${icon('search')}<input id="channel-search" type="search" placeholder="Найти канал" aria-label="Найти канал" value="${escape(channelQuery)}" autocomplete="off" spellcheck="false">${channelQuery ? `<button class="channel-search-clear" data-action="clear-channel-search" aria-label="Очистить поиск">${icon('close')}</button>` : ''}</div>
      <button id="channel-refresh" class="icon-button channel-refresh" data-action="reload-channels" aria-label="Обновить список каналов" title="Обновить" ${channelLoading ? 'disabled' : ''}>${icon('refresh')}</button>
    </div>
    <div class="channel-filter-row">
      <div class="channel-filters" role="group" aria-label="Показать каналы">
        <button id="channel-filter-all" data-action="channel-filter" data-filter="all" aria-pressed="${channelFilter === 'all'}">Все <span>${all.length}</span></button>
        <button id="channel-filter-favorites" data-action="channel-filter" data-filter="favorites" aria-pressed="${channelFilter === 'favorites'}">${icon('star')} Избранное <span>${favorites}</span></button>
      </div>
      <div class="channel-sort">
        <select id="channel-sort" aria-label="Сортировка каналов"><option value="rate" ${channelSort === 'rate' ? 'selected' : ''}>По ставке</option><option value="name" ${channelSort === 'name' ? 'selected' : ''}>По имени</option></select>${icon('chevron')}
      </div>
    </div>
    ${rows.length ? `<button id="channel-rate-help" class="channel-rate-help" data-action="channel-rate-info" title="Как считается ставка">${icon('info')}<span>Базовая ставка Free — <span class="channel-base-rate">${rateMoney(channelBaseRate(), 0)}</span> баллов/ч</span></button>` : ''}
  </div>
  ${channelError && all.length ? `<p class="channel-error" role="status">${icon('info')} ${escape(channelError)} Показан сохранённый список.</p>` : ''}
  <div class="channel-results" aria-busy="${channelLoading}">${content}</div>
  ${channelError ? `<p class="channel-retry-note" role="status">${channelLoading ? 'Повторяем подключение…' : 'Повторим запрос автоматически.'}</p>` : ''}`;
}
async function readChannelPreferences() {
  try {
    const stored = extension ? (await chrome.storage.local.get(CHANNEL_PREFS_KEY))[CHANNEL_PREFS_KEY] : JSON.parse(localStorage.getItem(CHANNEL_PREFS_KEY) || 'null');
    channelFavorites = new Set(Array.isArray(stored?.favorites) ? stored.favorites.filter(value => typeof value === 'string' && /^[a-z0-9_]{3,25}$/.test(value)) : []);
  } catch { /* Use the default list if local preferences are unavailable. */ }
}
function saveChannelPreferences() {
  const value = { favorites: [...channelFavorites] };
  channelPreferenceWrites = channelPreferenceWrites.catch(() => {}).then(async () => {
    try {
      if (extension) await chrome.storage.local.set({ [CHANNEL_PREFS_KEY]: value });
      else localStorage.setItem(CHANNEL_PREFS_KEY, JSON.stringify(value));
    } catch { notify('Не удалось сохранить настройки каналов.'); }
  });
  return channelPreferenceWrites;
}
function channelBaseRate() {
  return state.serverBaseRateMicro ?? channelData?.baseRateMicro ?? baseRate();
}
function channelRate(multiplier) {
  return Math.floor(channelBaseRate() * planInfo(state).multiplier * Math.round(multiplier * 1000) / 1000);
}
function renderChannelList() {
  if (screen !== 'channels' || state.auth !== 'ready') return;
  const scrollTop = document.querySelector('.screen-channels')?.scrollTop || 0;
  render(); document.querySelector('.screen-channels')?.scrollTo(0, scrollTop);
}
async function loadChannels() {
  if (channelLoading) return;
  if (!backendMode) { channelData = { channels: [] }; if (screen === 'channels') render(); return; }
  channelLoading = true;
  renderChannelList();
  try {
    channelData = await remote('channels');
    channelError = ''; channelFailures = 0; channelRetryAt = 0;
  } catch (error) {
    channelError = error.message || 'Не удалось связаться с сервером.';
    channelFailures++;
    channelRetryAt = Date.now() + Math.min(30_000, 2000 * 2 ** Math.min(channelFailures - 1, 4));
  } finally { channelLoading = false; renderChannelList(); }
}
function refreshChannelsWhenDue() {
  if (backendMode && channelError && screen === 'channels' && state?.auth === 'ready' && document.visibilityState === 'visible' && !channelLoading && Date.now() >= channelRetryAt) void loadChannels();
}
addEventListener('online', () => { channelRetryAt = 0; refreshChannelsWhenDue(); });
function paintRates() {
  const node = document.querySelector('.current-rate-value');
  if (node) node.textContent = rateMoney(rateMicro(state));
  document.querySelectorAll('.bonus-channel-rate').forEach(node => { node.textContent = rateMoney(channelRate(Number(node.dataset.multiplier)), 0); });
  const channelBase = document.querySelector('.channel-base-rate');
  if (channelBase) channelBase.textContent = rateMoney(channelBaseRate(), 0);
  syncMetricScale();
}
function syncMetricScale(sessionValue = document.querySelector('.session-number')?.dataset.value || '0,00') {
  const metrics = document.querySelector('.watch-balance');
  if (!metrics) return;
  const weight = value => [...value].reduce((sum, char) => sum + (/\d/.test(char) ? 1 : .4), 0);
  const width = Math.max(weight(rateMoney(rateMicro(state))), weight(sessionValue));
  const scale = String(Math.min(1, 5.4 / width));
  if (metrics.dataset.scale !== scale) {
    finishCounterAnimations();
    metrics.dataset.scale = scale;
    metrics.style.setProperty('--metric-scale', scale);
  }
  metrics.style.setProperty('--balance-scale', Math.min(1, 6.3 / weight(document.querySelector('.balance-value')?.textContent || '0,00')));
  metrics.style.setProperty('--gain-scale', Math.min(1, 7.5 / weight(document.querySelector('.today-value')?.textContent || '0,00')));
}
function settings() {
  const { name, initials, plan } = viewerProfile();
  const canAutostart = isAuto(state);
  const developerTools = productionBuild ? '' : `<section class="settings-section">
    <h2>Инструменты разработчика</h2>
    <div class="settings-card settings-tools">
      <label class="settings-row" for="environment">
        ${icon('layers')}<strong>Окружение</strong>
        <span class="settings-picker">
          <select id="environment">
            <option value="demo" ${!backendMode ? 'selected' : ''}>Демо</option>
            <option value="development" ${backendMode ? 'selected' : ''}>Dev-стенд</option>
          </select>
          ${icon('chevron')}
        </span>
      </label>
      ${backendMode ? `<button type="button" class="settings-row" data-action="dev-admin">
        ${icon('terminal')}<strong>Dev-админка</strong>${icon('arrow', 'settings-suffix')}
      </button>` : `<label class="settings-row" for="scenario">
        ${icon('screenPlay')}<strong>Состояние просмотра</strong>
        <span class="settings-picker settings-picker-scenario">
          <select id="scenario">${Object.entries(SCENARIOS).map(([key, value]) => `<option value="${key}" ${state.scenario === key ? 'selected' : ''}>${escape(value.title)}</option>`).join('')}</select>
          ${icon('chevron')}
        </span>
      </label>`}
    </div>
  </section>`;
  return `<section class="settings-card settings-account" aria-label="Аккаунт">
    <div class="settings-profile">
      <span class="settings-avatar" aria-hidden="true">${escape(initials)}</span>
      <div class="settings-account-copy">
        <strong class="settings-name" title="${escape(name)}">${escape(name)}</strong>
        <span class="settings-connection${backendMode ? ' is-connected' : ''}">${backendMode ? 'Telegram подключён' : 'Демо-аккаунт'}</span>
      </div>
      <span class="settings-plan">${escape(plan)}</span>
    </div>
    <button type="button" class="settings-row settings-telegram" data-action="telegram">
      ${icon('telegram')}<strong>Открыть бота в Telegram</strong>${icon('arrow', 'settings-suffix')}
    </button>
  </section>
  <section class="settings-section">
    <h2>Просмотр</h2>
    <div class="settings-card settings-row settings-viewing">
      <span class="settings-chip">${icon('bolt')}</span>
      <div>
        <strong>Автозапуск сессий</strong>
        <span class="settings-detail" id="settings-autostart-description">${canAutostart ? 'При активном просмотре' : 'Доступен в «Авто» и «Бусте»'}</span>
      </div>
      <button type="button" class="settings-toggle" role="switch" aria-label="Автозапуск сессий" aria-describedby="settings-autostart-description" aria-checked="${canAutostart && !!state.autoStart}" data-action="toggle-auto" ${canAutostart ? '' : 'disabled'}>
        <span>${canAutostart ? '' : icon('lock')}</span>
      </button>
    </div>
  </section>
  ${developerTools}
  <button type="button" class="settings-exit" data-action="reset-confirm">${icon('logout')}${backendMode ? 'Выйти из аккаунта' : 'Сбросить демо'}</button>`;
}
function render() {
  const oldMain = document.querySelector('.screen-' + screen), mainScroll = oldMain?.scrollTop ?? 0;
  const focused = ['channels', 'history'].includes(screen) && oldMain?.contains(document.activeElement) ? document.activeElement : null;
  const focusId = focused?.id, selection = ['channel-search', 'history-search'].includes(focusId) ? [focused.selectionStart, focused.selectionEnd] : null;
  if (state.auth !== 'ready') {
    clearSessionTransfer();
    clearTimeout(historySearchTimer);
    historyRequest++;
    historyPage = undefined;
    app.innerHTML = welcome();
  } else {
    const content = ({ home, channels, history: historyScreen, settings })[screen]();
    if (oldMain) {
      oldMain.innerHTML = content;
      const badge = app.querySelector('.user-badge');
      if (badge) {
        const profile = viewerProfile();
        if (badge.title !== `${profile.name} · Тариф ${profile.plan}`) badge.outerHTML = userBadge(profile);
      }
    } else {
      app.innerHTML = `${header()}<main class="app-content screen-${screen}${backendMode ? ' remote-screen' : ''}" tabindex="-1">${content}</main>${nav()}`;
    }
  }
  if (focusId) {
    const target = document.getElementById(focusId) || (focusId.startsWith('favorite-') ? document.querySelector('.channel-favorite, #channel-filter-favorites') : null);
    target?.focus({ preventScroll: true });
    if (selection) target?.setSelectionRange(...selection);
  }
  const newMain = document.querySelector('.screen-' + screen);
  if (newMain) newMain.scrollTop = mainScroll;
  clearTimeout(counterTimer);
  paintSessionCounter(false);
  scheduleCounterTick();
}

function paintSessionCounter(animate = true) {
  const node = document.querySelector('.session-number');
  if (!node) return;
  const frame = viewingCounters(state);
  const value = sessionAmount(frame.session);
  const balance = document.querySelector('.balance-value');
  const today = document.querySelector('.today-value');
  const timer = document.querySelector('.timer');
  const balanceText = money(frame.balance), todayText = money(frame.today), timeText = sessionTime(frame.elapsedMs);
  const sizeChanged = balance.textContent !== balanceText || today.textContent !== todayText;
  if (balance.textContent !== balanceText) balance.innerHTML = balanceMarkup(balanceText);
  if (today.textContent !== todayText) today.textContent = todayText;
  if (timer.textContent !== timeText) timer.textContent = timeText;

  const changed = node.dataset.value !== value;
  if (changed || sizeChanged) syncMetricScale(value);
  const duration = animate && !reducedMotion.matches ? coinRollDuration() : 0;
  if (changed) {
    // Finish the old number as a group before rolling any of its digits.
    finishCounterAnimations();
    paintCoinDigits(node, value, duration);
    node.nextElementSibling.textContent = `${value} ${pointUnit(value)}`;
  }
  playSessionTransfer(node, value);
}
function clearSessionTransfer() {
  if (!sessionTransfer) return;
  const transfer = sessionTransfer;
  sessionTransfer = undefined;
  transfer.animation?.cancel();
  transfer.element?.remove();
  app.classList.remove('session-transfer-active');
}
function playSessionTransfer(counter, value) {
  const transfer = sessionTransfer;
  if (!transfer || transfer.animation) return;
  if (state.sessionId !== transfer.id || sessionAmount(state.sessionEarnedMicro) !== transfer.amount || state.running || state.armed || reducedMotion.matches || document.hidden) {
    clearSessionTransfer();
    return;
  }
  if (value !== transfer.amount || counter.querySelector('.is-rolling')) return;

  const source = counter.closest('.session-counter');
  const target = app.querySelector('.bottom-nav [data-screen="history"] .icon');
  if (!target) { clearSessionTransfer(); return; }
  const start = source.getBoundingClientRect(), end = target.getBoundingClientRect(), bounds = app.getBoundingClientRect();
  const dx = end.x + (end.width - start.width) / 2 - start.x;
  const dy = end.y + (end.height - start.height) / 2 - start.y;
  const fontSize = getComputedStyle(source).fontSize;
  const element = document.createElement('span');
  element.className = 'session-flight coin-amount';
  element.setAttribute('aria-hidden', 'true');
  element.innerHTML = `<span>+${transfer.amount}</span>${icon('coins')}`;
  Object.assign(element.style, { left: `${start.x - bounds.x}px`, top: `${start.y - bounds.y}px`, width: `${start.width}px`, height: `${start.height}px`, fontSize });
  app.append(element);
  app.classList.add('session-transfer-active');
  transfer.element = element;
  transfer.animation = element.animate([
    { transform: 'translate(0, 0) scale(1)', opacity: 1 },
    { transform: `translate(${dx * .22}px, ${dy * .12 - 16}px) scale(1.02)`, opacity: 1, offset: .24 },
    { transform: `translate(${dx * .67}px, ${dy * .58 - 12}px) scale(.68)`, opacity: 1, offset: .62 },
    { transform: `translate(${dx}px, ${dy}px) scale(.14)`, opacity: 0 },
  ], { duration: 690, easing: 'cubic-bezier(.32,.07,.35,1)', fill: 'both' });
  transfer.animation.onfinish = () => {
    clearSessionTransfer();
    if (!target.isConnected) return;
    target.animate([
      { transform: 'scale(1)', color: '#ace4c9' },
      { transform: 'scale(1.24)', color: '#ace4c9', offset: .38 },
      { transform: 'scale(1)', color: getComputedStyle(target).color },
    ], { duration: 290, easing: 'ease-out' });
  };
}
function coinRollDuration() {
  const cent = MICRO / 100;
  const batch = state.sessionEarnedMicro - (state.displayCoins?.session ?? state.sessionEarnedMicro);
  const catchUp = state.displayCoins?.duration ?? COIN_CATCH_UP_MS;
  const stepMs = backendMode ? catchUp * cent / Math.max(batch, cent) : cent * 3_600_000 / Math.max(1, rateMicro(state));
  return Math.min(140, Math.max(35, stepMs * .7));
}
function paintCoinDigits(node, value, duration) {
  const previousValue = node.dataset.value;
  if (previousValue === value) return;
  if (node.children.length !== value.length) {
    const oldDigits = previousValue?.padStart(value.length, ' ');
    node.replaceChildren(...Array.from(value, (char, index) => {
      const column = document.createElement('span');
      if (char === ',') { column.className = 'counter-separator'; column.textContent = ','; return column; }
      column.className = 'counter-digit';
      const track = document.createElement('span');
      track.className = 'counter-track';
      for (let cell = 0; cell < 2; cell++) track.append(document.createElement('span'));
      if (oldDigits) {
        column.dataset.digit = oldDigits[index];
        track.firstElementChild.textContent = oldDigits[index];
      }
      column.append(track); return column;
    }));
    if (!previousValue || previousValue.length > value.length) duration = 0;
  }
  Array.from(value).forEach((digit, index) => {
    if (digit === ',') return;
    const column = node.children[index];
    if (column.dataset.digit === digit) return;
    const track = column.firstElementChild;
    column.counterAnimation?.cancel();
    column.counterAnimation = null;
    track.children[0].textContent = column.dataset.digit ?? digit;
    track.children[1].textContent = digit;
    if (duration > 0 && column.dataset.digit !== undefined) {
      column.classList.add('is-rolling');
      const animation = track.animate([
        { transform: 'translateY(0)' }, { transform: 'translateY(-1.2em)' }
      ], { duration, easing: 'cubic-bezier(.22,.8,.24,1)', fill: 'forwards' });
      column.counterAnimation = animation;
      animation.onfinish = () => {
        if (column.counterAnimation !== animation) return;
        track.children[0].textContent = digit;
        track.children[1].textContent = '';
        column.classList.remove('is-rolling');
        column.counterAnimation = null;
        animation.cancel();
      };
    } else track.children[0].textContent = digit;
    column.dataset.digit = digit;
  });
  node.dataset.value = value;
}
function finishCounterAnimations() {
  for (const column of document.querySelectorAll('.counter-digit')) {
    if (!column.counterAnimation) continue;
    const animation = column.counterAnimation; column.counterAnimation = null;
    column.firstElementChild.children[0].textContent = column.dataset.digit;
    column.firstElementChild.children[1].textContent = '';
    column.classList.remove('is-rolling');
    animation.cancel();
  }
}
function scheduleCounterTick() {
  clearTimeout(counterTimer);
  const from = state?.displayCoins;
  const finishing = state?.reason === 'stopped' && from && Date.now() < from.at + from.duration;
  const waitingToTransfer = sessionTransfer && !sessionTransfer.animation;
  if ((!state?.running && !finishing && !waitingToTransfer) || screen !== 'home' || document.visibilityState === 'hidden') return;
  counterTimer = setTimeout(() => {
    paintSessionCounter(!reducedMotion.matches);
    scheduleCounterTick();
  }, reducedMotion.matches ? 200 : 50);
}
function resetCounterTicker() {
  clearTimeout(counterTimer);
  if (reducedMotion.matches || document.hidden) clearSessionTransfer();
  finishCounterAnimations();
  paintSessionCounter(false);
  scheduleCounterTick();
}
reducedMotion.addEventListener('change', resetCounterTicker);
document.addEventListener('visibilitychange', resetCounterTicker);
addEventListener('pagehide', () => { clearTimeout(counterTimer); clearSessionTransfer(); });
function showModal({ title, description, symbol = 'info', tone = 'standard', content = '', actions = [{ label: 'Понятно', action: 'close' }] }) {
  const buttons = actions.map(({ label, action, style = 'primary', glyph, autofocus }) => `<button type="button" class="modal-button ${style}" data-modal="${action}"${autofocus ? ' autofocus' : ''}>${glyph ? icon(glyph) : ''}${label}</button>`).join('');
  modal.dataset.tone = tone;
  modal.innerHTML = `<header class="modal-header">
    <span class="modal-symbol">${icon(symbol)}</span>
    <h2 id="modal-title">${escape(title)}</h2>
    <button type="button" class="icon-button modal-close" data-modal="close" aria-label="Закрыть">${icon('close')}</button>
  </header>
  <div class="modal-body" tabindex="0">
    <p id="modal-description">${escape(description)}</p>
    ${content}
  </div>
  <footer class="modal-footer${actions.length > 1 ? ' modal-footer-confirm' : ''}">${buttons}</footer>`;
  modal.showModal();
}
function showPlanModal(planKey, title, description, content = '') {
  const plan = PLANS[planKey];
  showModal({
    title, description, symbol: 'bolt',
    content: `${content}<div class="modal-plan"><strong>Подписка «${plan.name}»</strong><span><strong>${plan.price} ₽</strong> / 30 дней</span></div>
      <p class="modal-note">Оплата пока недоступна.</p>`,
    actions: [{ label: 'Тарифы в Telegram', action: 'telegram', glyph: 'telegram' }],
  });
}
function modalRateDetails(base, currentChannel = false) {
  return `<dl class="modal-breakdown">
    <div><dt>Базовая ставка</dt><dd>${rateMoney(base, 0)} <small>баллов/ч</small></dd></div>
    <div><dt>Ваш тариф</dt><dd>×${factor(planInfo(state).multiplier)}</dd></div>
    ${currentChannel ? `<div><dt>Коэффициент канала</dt><dd>×${factor(state.channelMultiplier ?? 1)}</dd></div>
      <div class="modal-rate-total"><dt>Итоговая ставка</dt><dd>${rateMoney(rateMicro(state), 0)} <small>баллов/ч</small></dd></div>` : ''}
  </dl>`;
}
app.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.screen) return go(button.dataset.screen);
  const action = button.dataset.action;
  try {
  switch (action) {
    case 'boost-info': {
      const currentRate = rateMicro(state);
      const boostRate = boostRateMicro();
      const comparison = currentRate > 0 ? `<dl class="modal-breakdown modal-comparison">
        <div><dt>Сейчас</dt><dd>${rateMoney(currentRate, 0)} <small>баллов/ч</small></dd></div>
        <div class="modal-rate-total"><dt>С Бустом</dt><dd>${rateMoney(boostRate, 0)} <small>баллов/ч</small></dd></div>
      </dl>` : '';
      showPlanModal('boost', 'С Бустом — баллы ×2', 'Автозапуск входит в подписку. Бонус канала сохраняется.', comparison);
      break;
    }
    case 'channel-filter':
      channelFilter = button.dataset.filter === 'favorites' ? 'favorites' : 'all';
      document.querySelector('.screen-channels').scrollTop = 0; renderChannelList(); break;
    case 'favorite-channel': {
      const channel = button.dataset.channel;
      if (!channelData?.channels.some(item => item.channel === channel)) break;
      if (channelFavorites.has(channel)) channelFavorites.delete(channel); else channelFavorites.add(channel);
      renderChannelList(); await saveChannelPreferences(); break;
    }
    case 'clear-channel-search': case 'reset-channel-filters':
      channelQuery = '';
      if (action === 'reset-channel-filters') channelFilter = 'all';
      renderChannelList(); document.querySelector('#channel-search')?.focus(); break;
    case 'channel-rate-info':
      showModal({
        title: 'Ставка канала', symbol: 'trend',
        description: 'Базовая ставка умножается на ваш тариф и коэффициент канала.',
        content: `${modalRateDetails(channelBaseRate())}<p class="modal-note">Ставки уже учитывают ваш тариф. Баллы начисляются при активном просмотре прямого эфира со звуком.</p>`,
      });
      break;
    case 'dev-admin': await remote('admin'); break;
    case 'environment': await setEnvironment(backendMode ? 'demo' : 'development'); break;
    case 'reload-channels': await loadChannels(); break;
    case 'reload-history': await loadHistory(); break;
    case 'history-more': await loadHistory(true); break;
    case 'clear-history-search':
      historyQuery = '';
      void loadHistory();
      document.getElementById('history-search')?.focus(); break;
    case 'login': case 'join': case 'start': case 'stop': await dispatch({ type: action }); break;
    case 'verify': if (!backendMode && !state.channelSubscribed) notify('Сначала нажмите «Подписаться на канал».'); else await dispatch({ type: 'verify' }); break;
    case 'reset-login': await dispatch({ type: 'reset' }); break;
    case 'autostart-plans':
      showPlanModal('auto', 'Автозапуск', 'Начисления запускаются автоматически, когда вы смотрите прямой эфир Twitch и выполнены условия просмотра.');
      break;
    case 'toggle-auto': await dispatch({ type: 'autostart', value: !state.autoStart }); break;
    case 'telegram': await remote('telegram'); break;
    case 'twitch-login': await remote('twitch-login'); break;
    case 'reset-confirm':
      showModal({
        title: backendMode ? 'Выйти из аккаунта?' : 'Начать демо заново?',
        symbol: backendMode ? 'logout' : 'refresh', tone: 'warning',
        description: backendMode ? 'Ваш баланс и история сохранятся в аккаунте.' : 'Тестовый баланс и история будут сброшены. Расширение вернётся на экран входа.',
        actions: [
          { label: 'Отмена', action: 'close', style: 'secondary', autofocus: true },
          { label: backendMode ? 'Выйти' : 'Сбросить демо', action: 'reset', style: 'danger' },
        ],
      });
      break;
    case 'rate-info':
      showModal({
        title: 'Как начисляются баллы?', symbol: 'coins',
        description: 'Ставка зависит от вашего тарифа и бонуса канала.',
        content: `${modalRateDetails(baseRate(), true)}<p class="modal-note">Баллы тестовые и не имеют денежного курса.</p>`,
      });
      break;
  }
  } catch (error) { if (!handleSubscriptionError(error)) notify(error.message); }
});
app.addEventListener('input', event => {
  if (event.target.id === 'history-search') {
    historyQuery = event.target.value;
    document.querySelector('.screen-history').scrollTop = 0;
    if (!backendMode) { void loadHistory(); return; }
    historyRequest++;
    clearTimeout(historySearchTimer);
    historySearchTimer = setTimeout(loadHistory, 230);
    return;
  }
  if (event.target.id !== 'channel-search') return;
  channelQuery = event.target.value;
  document.querySelector('.screen-channels').scrollTop = 0; renderChannelList();
});
app.addEventListener('change', async event => {
  if (event.target.id === 'history-sort') {
    historySort = Object.hasOwn(historySorts, event.target.value) ? event.target.value : 'recent';
    document.querySelector('.screen-history').scrollTop = 0;
    await loadHistory(); return;
  }
  if (event.target.id === 'channel-sort') {
    channelSort = event.target.value === 'name' ? 'name' : 'rate';
    document.querySelector('.screen-channels').scrollTop = 0; renderChannelList(); return;
  }
  if (event.target.id === 'environment') { await setEnvironment(event.target.value); return; }
  if (event.target.id === 'scenario') await dispatch({ type: 'scenario', value: event.target.value });
});
modal.addEventListener('click', async event => {
  if (modal.hasAttribute('aria-busy')) return;
  if (event.target === modal) {
    const { left, right, top, bottom } = modal.getBoundingClientRect();
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) modal.close();
    return;
  }
  const button = event.target.closest('[data-modal]');
  if (!button || button.disabled) return;
  const action = button.dataset.modal;
  if (action === 'close') { modal.close(); return; }
  modal.setAttribute('aria-busy', 'true');
  const buttons = modal.querySelectorAll('button');
  buttons.forEach(control => { control.disabled = true; });
  try {
    if (action === 'telegram') await remote('telegram');
    else if (action === 'reset') { await dispatch({ type: 'reset' }); screen = 'home'; }
    modal.close();
  } catch (error) { modal.close(); notify(error.message); }
  finally {
    modal.removeAttribute('aria-busy');
    buttons.forEach(control => { control.disabled = false; });
  }
});
modal.addEventListener('cancel', event => {
  if (modal.hasAttribute('aria-busy')) event.preventDefault();
});

function guestRemote() { return { ...initialState(), balanceMicro: 0, todayMicro: 0, history: [], remote: true, serverRateMicro: 0, sessionEarnedMicro: 0 }; }
function handleSubscriptionError(error) {
  if (error.code !== 'telegram_subscription_required') return false;
  if (state.auth === 'guest' && state.loginNotice === error.message) return true;
  accountRevision++;
  state = { ...guestRemote(), loginNotice: error.message };
  screen = 'home';
  if (modal.open) modal.close();
  render();
  return true;
}
function applyRemote(next) {
  if (next.auth === 'ready' && next.currency !== 'WATCH_COIN') throw new Error('Обновите сервер MoneyDrops для работы с баллами.');
  state = remoteCounterState(next, state);
}
async function refreshRemote() {
  if (refreshing || sessionAction) { refreshPending = true; return; }
  refreshing = true;
  const revision = accountRevision;
  try {
    if (state.auth !== 'ready') {
      if (await remote('pending')) {
        const result = await remote('poll');
        if (result.status !== 'ready') { if (state.auth !== 'channel') { state.auth = 'channel'; render(); } return; }
      }
    }
    const next = await remote('state');
    if (revision !== accountRevision) return;
    const mediaChanged = ['twitchAuthenticated','live','playing','visible','focused','audible','seeking','creator','pageUrl','platform'].some(key => state.media?.[key] !== next.media?.[key]);
    const eventsChanged = JSON.stringify((state.sessions ?? []).map(row => [row.id, row.active])) !== JSON.stringify((next.sessions ?? []).map(row => [row.id, row.active]));
    const important = state.profile?.name !== next.profile?.name || eventsChanged || state.rewardMultiplier !== next.rewardMultiplier || state.channelMultiplier !== next.channelMultiplier || state.bonusChannel?.channel !== next.bonusChannel?.channel || mediaChanged || !!state.serverError !== !!next.serverError || state.reason !== next.reason || state.armed !== next.armed || state.otherInstallation !== next.otherInstallation || state.auth !== next.auth || state.running !== next.running || state.plan !== next.plan || state.scenario !== next.scenario || state.autoStart !== next.autoStart;
    const hadActive = state.sessions?.find(row => row.active)?.id;
    const hasActive = next.sessions?.find(row => row.active)?.id;
    applyRemote(next);
    if (screen === 'history' && hadActive && hadActive !== hasActive) void loadHistory();
    else if (important) render();
    else { paintRates(); refreshLiveHistory(); paintSessionCounter(state.running || !!state.displayCoins?.duration); }
  } catch (error) {
    if (revision !== accountRevision) return;
    if (handleSubscriptionError(error)) return;
    if (state.auth === 'ready') { state.running = false; state.serverError = error.message; render(); }
  } finally { refreshing = false; if (refreshPending) { refreshPending = false; void refreshRemote(); } }
}
await readChannelPreferences();
state = backendMode ? guestRemote() : settle(await read());
if (backendMode) {
  try { serverConfig = await remote('config'); } catch (error) { state.serverError = error.message; }
  await refreshRemote();
}
if (app.querySelector('.app-splash')) render();
if (extension) chrome.runtime.onMessage.addListener((message, sender) => {
  if (backendMode && sender.id === chrome.runtime.id && message?.type === 'MD_STATE_CHANGED') void refreshRemote();
});
await save();
let ticks = 0;
setInterval(() => {
  const previous = state.running, previousPlan = state.plan;
  if (!backendMode) state = settle(state);
  if (previous !== state.running || previousPlan !== state.plan) render();
  if (!backendMode) paintSessionCounter();
  refreshLiveHistory();
  refreshChannelsWhenDue();
  if (backendMode && ++ticks % 2 === 0) refreshRemote();
  else if (!backendMode && (++ticks % 5 === 0 || previous !== state.running)) save();
}, 1000);
addEventListener('pagehide', () => { if (!backendMode) { state = settle(state); save(); } });
