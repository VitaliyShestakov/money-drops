import { liveBlockReason } from './toolbar.js';
import { environment, setEnvironment, remote } from './client.js';
import { BUILD_ENV } from './runtime-config.js';
import { initialState, update, settle, isAuto, planInfo, rateMicro, PLANS, SCENARIOS, MICRO, sessionTime, sessionMicro, sessionAmount, remoteCounterState } from './model.js';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const extension = location.protocol === 'chrome-extension:';
if (!extension) document.documentElement.dataset.preview = 'true';
const KEY = 'money-drops-coins-demo-v2';
const productionBuild = BUILD_ENV === 'production';
const backendMode = await environment() !== 'demo';
let serverConfig = {}, refreshing = false, refreshPending = false;
let state, screen = 'home', writeQueue = Promise.resolve(), notificationTimer;
let counterTimer;
let channelData = null, channelLoading = false, channelError = '', channelRetryAt = 0, channelFailures = 0;
const factor = value => Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const baseRate = () => backendMode ? (state.serverBaseRateMicro ?? 0) : rateMicro(state) / planInfo(state).multiplier;
const combinedMultiplier = () => backendMode ? (state.rewardMultiplier ?? planInfo(state).multiplier) : planInfo(state).multiplier;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const money = value => (value / MICRO).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateMoney = value => (value / MICRO).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
  settings: '<path d="m9 3-1 3-3 1v3l-2 2 2 2v3l3 1 1 3h6l1-3 3-1v-3l2-2-2-2V7l-3-1-1-3z"/><circle cx="12" cy="12" r="3"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>', back: '<path d="m14 5-7 7 7 7M7 12h13"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>', check: '<path d="m5 12 4 4L19 6"/>',
  play: '<path d="m8 4 12 8-12 8z"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  bolt: '<path d="m14 2-3 8h8L9 22l2-9H4z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  headphones: '<path d="M3 14v-3a9 9 0 0 1 18 0v3"/><rect x="3" y="12" width="4" height="8" rx="2"/><rect x="17" y="12" width="4" height="8" rx="2"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  video: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>',
  telegram: '<path d="m22 3-5 18-6-6-4 3 1-7z"/><path d="m8 11 9-5-6 9"/>',
  twitch: '<path d="M5 2H2v16h5v4l4-4h6l5-5V2H5Z"/><path d="M9 6v6M16 6v6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
  trend: '<path d="m3 17 7-7 4 4 7-7m-6 0h6v6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  refresh: '<path d="M20 7a9 9 0 1 0 1 9M20 2v6h-6"/>'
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
  if (backendMode) {
    if (action.type === 'login') { await remote('login'); state = { ...state, auth: 'channel' }; }
    else if (action.type === 'join') await remote('channel');
    else if (action.type === 'verify') {
      const result = await remote('poll');
      if (result.status === 'ready') applyRemote(await remote('state'));
      else notify('Подтвердите вход и подписку в Telegram-боте.');
    }
    else if (action.type === 'reset') { await remote('logout'); state = guestRemote(); }
    else if (['start','stop','autostart'].includes(action.type)) {
      const value = action.type === 'autostart' ? { value: action.value } : {};
      applyRemote(await remote(action.type, value));
    }
  } else state = update(state, action);
  clearTimeout(notificationTimer);
  document.querySelector('#notifications').classList.remove('visible');
  render(); await save();
}
function go(next) { screen = next; render(); document.querySelector('main')?.scrollTo(0, 0); if (next === 'channels') void loadChannels(); }
function environmentBadge() {
  return productionBuild ? '<span class="demo-label"><span></span>Prod</span>' : `<button class="demo-label" data-action="environment" title="Переключить окружение" aria-label="Переключить окружение"><span></span>${backendMode ? 'Dev' : 'Демо'}</button>`;
}
function header() {
  const titles = { settings: 'Настройки', channels: 'Бонусные каналы' };
  return `<header class="app-header">${screen === 'home' ? `<div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>` : `<div class="page-heading"><button class="icon-button" data-screen="home" aria-label="На главную">${icon('back')}</button><h1>${titles[screen]}</h1></div>`}<div class="header-actions">${screen === 'home' ? `<a class="twitch-shortcut" href="https://www.twitch.tv/" target="_blank" rel="noopener noreferrer" title="Открыть главную Twitch" aria-label="Открыть главную Twitch">${icon('twitch')}<span>Twitch</span></a>` : ''}${environmentBadge()}${screen !== 'settings' ? `<button class="icon-button" data-screen="settings" aria-label="Настройки">${icon('settings')}</button>` : ''}</div></header>`;
}
function nav() {
  return `<nav class="bottom-nav" aria-label="Основная навигация">${[['home', 'Главная'], ['channels', 'Каналы'], ['settings', 'Настройки']].map(([key, title]) => `<button data-screen="${key}" ${screen === key ? 'aria-current="page"' : ''}>${icon(key === 'channels' ? 'twitch' : key)}<span>${title}</span>${screen === key ? '<i></i>' : ''}</button>`).join('')}</nav>`;
}
const eventTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const eventDateTime = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function sessionHistory() {
  const today = new Date().toDateString();
  const events = (state.sessionEvents ?? []).map(({ kind, at }) => {
    const started = kind === 'started';
    const date = new Date(at);
    if (!Number.isFinite(date.getTime())) return '';
    const label = date.toDateString() === today ? eventTime.format(date) : eventDateTime.format(date);
    return `<li class="session-event" data-kind="${started ? 'started' : 'stopped'}">
      <span class="session-event-icon">${icon(started ? 'play' : 'stop')}</span>
      <span>${started ? 'Сессия начата' : 'Сессия остановлена'}</span>
      <time datetime="${date.toISOString()}">${label}</time>
    </li>`;
  }).join('');
  return `<section class="session-history" aria-labelledby="session-history-title">
    <h2 id="session-history-title">История сессий</h2>
    ${events ? `<ol>${events}</ol>` : '<p>Здесь появятся запуски и остановки.</p>'}
  </section>`;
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
  const scenario = SCENARIOS[state.scenario];
  const active = state.running;
  const viewing = backendMode ? state.media : null;
  const currentPlatform = 'Twitch';
  const creator = viewing?.creator;
  const currentTitle = viewing?.title;

  const nonLiveReason = liveBlockReason(viewing);
  const sessionStarted = backendMode ? state.armed : active;
  const playing = backendMode ? !!viewing?.playing : !['paused','offline'].includes(state.scenario);
  const visible = backendMode ? !!(viewing?.visible && viewing?.focused) : state.scenario !== 'hidden';
  const audible = backendMode ? !!viewing?.audible : state.scenario !== 'muted';
  let status = { kind: 'idle', title: 'Не запущено', reason: 'Нажмите «Начать»' };
  const paused = reason => ({ kind: 'paused', title: 'Пауза', reason });
  if (state.serverError) status = { kind: 'error', title: 'Нет связи с сервером' };
  else if (state.otherInstallation) status = paused('Сессия на другом устройстве');
  else if (nonLiveReason) status = paused(nonLiveReason);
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
  const conditions = `<div class="conditions" aria-label="Условия просмотра"><span class="${playing ? '' : 'invalid'}">${icon('video')}${playing ? 'Видео идёт' : backendMode && !viewing ? 'Видео не найдено' : 'Видео на паузе'}</span><span class="${visible ? '' : 'invalid'}">${icon('eye')}${visible ? 'Вкладка активна' : 'Вкладка неактивна'}</span><span class="${audible ? '' : 'invalid'}">${icon('headphones')}${audible ? 'Звук включён' : backendMode && !viewing ? 'Звук не проверен' : 'Звук выключен'}</span></div>`;
  const blocked = backendMode ? (!!state.otherInstallation || (!sessionStarted && !!nonLiveReason)) : !scenario.eligible;
  const multiplier = combinedMultiplier();
  const boosted = multiplier > 1 && rateMicro(state) > baseRate();
  const twitchTitle = currentTitle || (backendMode && !viewing ? 'Откройте прямой эфир' : scenario.title);

  return `
  <section class="viewing-status status-${status.kind}" role="status" aria-live="polite" aria-atomic="true">
    <div class="status-summary">
      <span class="status-dot" aria-hidden="true"></span>
      <div class="status-copy">
        <strong class="status-title">${status.title}</strong>
        ${status.reason ? `<span class="status-reason">${status.reason}</span>` : ''}
      </div>
    </div>
    ${conditions}
  </section>
  <section class="watch-card ${active ? 'is-running' : ''}" aria-label="Баланс и сессия">
    <div class="watch-stream">
      <span class="platform-icon">${icon('twitch')}</span>
      <div class="viewing-details">
        <strong class="viewing-creator" title="${escape(creator || currentPlatform)}">${escape(currentPlatform)}${creator ? ` · ${escape(creator)}` : ''}</strong>
        <span class="viewing-tab" title="${escape(twitchTitle)}">${escape(twitchTitle)}</span>
      </div>
      <span class="timer" aria-label="Время сессии">${sessionTime(state.elapsedMs)}</span>
    </div>
    <div class="watch-balance">
      <div class="watch-balance-label">Монеты просмотра <span class="small-badge">Тестовые</span></div>
      <div class="watch-balance-amount"><span class="balance-value">${money(state.balanceMicro)}</span><span class="watch-coin" aria-hidden="true"></span></div>
      <div class="watch-delta">${icon('trend')}<span>+<span class="today-value">${money(state.todayMicro)}</span></span><span>сегодня</span></div>
    </div>
    <div class="watch-metrics">
      <div class="watch-rate ${boosted ? 'is-boosted' : ''}">
        <span class="metric-label">Ставка <button type="button" class="inline-info" data-action="rate-info" aria-label="Как рассчитывается ставка">${icon('info')}</button></span>
        <div class="watch-rate-value">
          <strong><span class="current-rate-value">${rateMoney(rateMicro(state))}</span> <small>монет/час</small></strong>
          ${boosted ? `<span class="rate-multiplier" title="Повышенная ставка · подписка ×${factor(planInfo(state).multiplier)} · канал ×${factor(state.channelMultiplier ?? 1)}" aria-label="Повышенная ставка ×${factor(multiplier)}">${icon('bolt')}×${factor(multiplier)}</span>` : ''}
        </div>
      </div>
      <div class="watch-earned">
        <span class="metric-label">За сессию</span>
        <strong class="session-counter"><span class="session-number" aria-hidden="true"></span><span class="session-value-a11y"></span><small aria-hidden="true">◈</small></strong>
      </div>
    </div>
    <div class="session-actions">
      <button class="primary-button session-button ${sessionStarted ? 'running-button' : ''}" data-action="${sessionStarted ? 'stop' : 'start'}" ${blocked ? 'disabled' : ''}>${icon(sessionStarted ? 'stop' : 'play')} ${sessionStarted ? 'Остановить' : 'Начать'}</button>
      ${sessionAutostart()}
    </div>
    ${sessionHistory()}
  </section>
  <button class="upgrade-card telegram-card" data-action="telegram"><span class="upgrade-symbol">${icon('telegram')}</span><span><strong>Кейсы и инвентарь — в Telegram</strong><span>Откройте Money Drops через бота</span></span>${icon('arrow')}</button>`;
}
function welcome() {
  if (state.auth === 'channel') return `<header class="welcome-header"><div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>${environmentBadge()}</header><main class="onboarding"><div class="step-label">ПОЧТИ ГОТОВО · ШАГ 2 ИЗ 2</div><div class="telegram-art">${icon('telegram')}</div><h1>Будем на связи</h1><p>Подпишитесь на канал Money Drops.<br>Там — обновления и всё о бонусах.</p><div class="channel-card">${logo}<div><strong>Money Drops</strong><span>Официальный канал проекта</span></div><span class="verified-badge">${icon('check')}</span></div><button class="${state.channelSubscribed ? 'secondary-button' : 'primary-button'}" data-action="join">${icon(state.channelSubscribed ? 'check' : 'telegram')}${state.channelSubscribed ? 'Вы подписаны' : 'Подписаться на канал'}</button><button class="${state.channelSubscribed ? 'primary-button' : 'secondary-button'}" data-action="verify">${icon('check')}Проверить подписку</button><p class="demo-footnote">${backendMode ? 'Подтвердите вход в боте и вернитесь в расширение.' : 'В демо подписка имитируется.<br>Telegram не открывается.'}</p></main><footer class="welcome-footer"><button class="text-link" data-action="reset-login">Вернуться назад</button></footer>`;
  return `<header class="welcome-header"><div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>${environmentBadge()}</header><main class="welcome"><div class="hero-orbit" aria-hidden="true"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><span class="floating-platform float-twitch">${icon('twitch')}</span><span class="orbit-star star-one">✦</span><span class="orbit-star star-two">✦</span><img src="assets/icon.svg" class="hero-drop" alt="" width="108" height="108"><span class="hero-pill">${icon('bolt')}Ваше время — с бонусом</span></div><div class="eyebrow">СМОТРИТЕ ПРИВЫЧНОЕ</div><h1>Любимый контент.<br><span>Монеты за просмотр.</span></h1><p>Смотрите Twitch —<br>копите монеты на тестовые кейсы.</p><button class="primary-button telegram-button" data-action="login">${icon('telegram')}Войти через Telegram${icon('arrow')}</button><span class="no-password">Без паролей. Всего пара нажатий.</span></main><footer class="welcome-footer"><span>${icon('lock')}${backendMode ? (state.serverError || (productionBuild ? 'Тестовые монеты · реальные предметы не выдаются' : 'Dev-стенд · тестовые монеты')) : 'Демо: просмотр и монеты имитируются'}</span></footer>`;
}
function channels() {
  const rows = channelData?.channels || [];
  const content = channelLoading && !channelData && !channelError ? '<div class="empty-state" role="status"><h2>Загружаем каналы…</h2></div>' : rows.length ? `<div class="bonus-channel-list">${rows.map(channel => `<a class="bonus-channel-card" href="${escape(channel.url)}" target="_blank" rel="noopener noreferrer"><span class="platform-icon">${icon('twitch')}</span><div class="bonus-channel-details"><strong>${escape(channel.displayName)}</strong><span>Twitch · ${escape(channel.channel)}</span><span class="bonus-channel-rate" data-multiplier="${channel.multiplier}">≈ ${rateMoney(channelRate(channel.multiplier))} монет/час</span></div><span class="bonus-channel-factor">×${factor(channel.multiplier)}</span>${icon('arrow')}</a>`).join('')}</div>` : `<div class="empty-state">${icon('twitch')}<h2>${channelError ? 'Не удалось загрузить' : 'Скоро здесь будут каналы'}</h2><p>${channelError ? escape(channelError) : backendMode ? 'Каналы с повышенной ставкой появятся здесь.' : 'Список загружается с сервера в Dev-режиме.'}</p></div>`;
  return `<section class="channels-intro"><span class="eyebrow">СМОТРИТЕ С БОНУСОМ</span><h2>Знакомые стримы.<br><span>Ставка выше.</span></h2><p>У этих Twitch-каналов действует дополнительный коэффициент к ставке просмотра.</p></section><div class="section-heading"><h2>Каналы с повышенной ставкой</h2><button class="icon-button" data-action="reload-channels" aria-label="Обновить список каналов" ${channelLoading ? 'disabled' : ''}>${icon('refresh')}</button></div>${channelError && rows.length ? `<p class="field-error channel-error" role="status">${escape(channelError)} Последний загруженный список сохранён.</p>` : ''}${content}${channelError ? `<p class="channel-retry-note" role="status">${channelLoading ? 'Повторяем подключение…' : 'Повторим запрос автоматически. Можно обновить вручную.'}</p>` : ''}<div class="notice subdued-notice">${icon('bolt')}<p>${planInfo(state).multiplier === 2 ? 'У вас Буст ×2. Ставки в списке уже учитывают подписку.' : 'Канал ×1,5 и Буст ×2 дают итог ×3.'}</p></div><p class="plans-disclaimer">Скорость постоянная. Повышение действует при активном просмотре выбранного канала; условие участия — подтверждённый просмотр.</p>`;
}
function channelRate(multiplier) {
  return Math.floor((state.serverBaseRateMicro ?? channelData?.baseRateMicro ?? baseRate()) * planInfo(state).multiplier * Math.round(multiplier * 1000) / 1000);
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
  document.querySelectorAll('.bonus-channel-rate').forEach(node => { node.textContent = `≈ ${rateMoney(channelRate(Number(node.dataset.multiplier)))} монет/час`; });
}
function settings() {
  return `<div class="profile-card"><span class="avatar">MD<span></span></span><div><strong>${escape(state.profile?.name || 'Участник')}</strong><span>Аккаунт Telegram · подключён</span></div><span class="small-badge">${planInfo(state).name}</span></div><section class="panel settings-panel"><div class="setting-row"><div><strong>Автозапуск сессий</strong><span>${isAuto(state) ? 'При активном просмотре' : 'Доступен в «Авто» и «Бусте»'}</span></div><button class="toggle" role="switch" aria-label="Автозапуск сессий" aria-checked="${isAuto(state) && state.autoStart}" data-action="toggle-auto" ${!isAuto(state) ? 'disabled' : ''}><span></span></button></div></section><p class="settings-description coins-description">Кейсы, инвентарь и подписки находятся в Telegram Mini App. Монеты не имеют денежного курса. Сейчас доступны только тестовые предметы.</p><button class="secondary-button" data-action="telegram">${icon('telegram')}Открыть Telegram</button>${!productionBuild && backendMode ? '<button class="secondary-button reset-button" data-action="dev-admin">Открыть dev-админку</button>' : ''}<button class="text-link reset-button" data-action="reset-confirm">${backendMode ? 'Выйти из аккаунта' : 'Сбросить демо'}</button>${!backendMode ? `<label class="field-label" for="scenario">Демо: состояние просмотра</label><div class="select-wrap"><select id="scenario">${Object.entries(SCENARIOS).map(([key,value])=>`<option value="${key}" ${state.scenario===key?'selected':''}>${escape(value.title)}</option>`).join('')}</select></div>` : ''}${productionBuild?'':`<label class="field-label environment-label" for="environment">Окружение</label><select id="environment"><option value="demo" ${!backendMode?'selected':''}>Визуальное демо</option><option value="development" ${backendMode?'selected':''}>Dev-стенд</option></select>`}<p class="demo-footnote coins-description">Money Drops 0.3.0 · Тестовые монеты</p>`;
}
function render() {
  app.innerHTML = state.auth !== 'ready' ? welcome() : `${header()}<main class="app-content screen-${screen}${backendMode ? ' remote-screen' : ''}" tabindex="-1">${({ home, settings, channels })[screen]()}</main>${nav()}`;
  clearTimeout(counterTimer);
  paintSessionCounter(false);
  scheduleCounterTick();
}

function paintSessionCounter(animate = true) {
  const node = document.querySelector('.session-number');
  if (!node) return;
  const value = sessionAmount(sessionMicro(state, Date.now()));
  if (node.dataset.value === value) return;
  if (node.children.length !== value.length) {
    node.replaceChildren(...Array.from(value, (char, index) => {
      const column = document.createElement('span');
      if (char === ',') { column.className = 'counter-separator'; column.textContent = ','; return column; }
      column.className = 'counter-digit';
      const track = document.createElement('span');
      track.className = 'counter-track';
      for (let cell = 0; cell < 2; cell++) track.append(document.createElement('span'));
      column.append(track); return column;
    }));
    animate = false;
  }
  // Finish the previous number as one group before animating its successor.
  // A carried prefix must not remain at the old digit while the suffix advances.
  finishCounterAnimations();
  Array.from(value).forEach((digit, index) => {
    if (digit === ',') return;
    const column = node.children[index];
    if (column.dataset.digit === digit) return;
    const track = column.firstElementChild;
    column.counterAnimation?.cancel();
    column.counterAnimation = null;
    track.children[0].textContent = column.dataset.digit ?? digit;
    track.children[1].textContent = digit;
    if (animate && !reducedMotion.matches && column.dataset.digit !== undefined) {
      const stepMs = (MICRO / 100) * 3_600_000 / Math.max(1, rateMicro(state));
      const duration = Math.min(180, Math.max(40, stepMs * .75));
      const animation = track.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-1.2em)' }], { duration, easing: 'cubic-bezier(.25,.1,.25,1)', fill: 'forwards' });
      column.counterAnimation = animation;
      animation.onfinish = () => {
        if (column.counterAnimation !== animation) return;
        track.children[0].textContent = digit;
        track.children[1].textContent = '';
        column.counterAnimation = null;
        animation.cancel();
      };
    } else track.children[0].textContent = digit;
    column.dataset.digit = digit;
  });
  node.dataset.value = value;
  document.querySelector('.session-value-a11y').textContent = value;
}
function finishCounterAnimations() {
  for (const column of document.querySelectorAll('.counter-digit')) {
    if (!column.counterAnimation) continue;
    const animation = column.counterAnimation; column.counterAnimation = null;
    column.firstElementChild.children[0].textContent = column.dataset.digit;
    animation.cancel();
  }
}
function scheduleCounterTick() {
  clearTimeout(counterTimer);
  if (!state?.running || screen !== 'home' || document.visibilityState === 'hidden') return;
  counterTimer = setTimeout(() => {
    paintSessionCounter(!reducedMotion.matches);
    scheduleCounterTick();
  }, reducedMotion.matches ? 1000 : 50);
}
function resetCounterTicker() {
  clearTimeout(counterTimer);
  finishCounterAnimations();
  paintSessionCounter(false);
  scheduleCounterTick();
}
reducedMotion.addEventListener('change', resetCounterTicker);
document.addEventListener('visibilitychange', resetCounterTicker);
addEventListener('pagehide', () => clearTimeout(counterTimer));
function showModal(title, body, buttons) {
  modal.innerHTML = `<div class="modal-top"><span class="modal-symbol">${icon('info')}</span><button class="icon-button" data-modal="close" aria-label="Закрыть">${icon('close')}</button></div><h2 id="modal-title">${title}</h2>${body}<div class="modal-buttons">${buttons}</div>`;
  modal.showModal();
}
app.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  if (button.dataset.screen) return go(button.dataset.screen);
  const action = button.dataset.action;
  try {
  switch (action) {
    case 'environment': await setEnvironment(backendMode ? 'demo' : 'development'); break;
    case 'dev-admin': await remote('admin'); break;
    case 'reload-channels': await loadChannels(); break;
    case 'login': case 'join': case 'start': case 'stop': await dispatch({ type: action }); break;
    case 'verify': if (!backendMode && !state.channelSubscribed) notify('Сначала нажмите «Подписаться на канал».'); else await dispatch({ type: 'verify' }); break;
    case 'reset-login': await dispatch({ type: 'reset' }); break;
    case 'autostart-plans':
      showModal(
        'Автозапуск',
        `<p>Начисления запускаются сами, когда вы смотрите прямой эфир Twitch и условия просмотра выполнены.</p>
         <p class="autostart-plan-price"><strong>Подписка «Авто»</strong><span>${PLANS.auto.price} ₽ / 30 дней</span></p>`,
        '<button class="primary-button" data-modal="telegram">Посмотреть тарифы в Telegram</button>'
      );
      break;
    case 'toggle-auto': await dispatch({ type: 'autostart', value: !state.autoStart }); break;
    case 'telegram': await remote('telegram'); break;
    case 'rate-info': showModal('Как начисляются монеты?', `<p>База ${rateMoney(baseRate())} монет/час × подписка ${factor(planInfo(state).multiplier)} × канал ${factor(state.channelMultiplier ?? 1)} = <strong>${rateMoney(rateMicro(state))} монет/час</strong>.</p><p>Монеты не имеют денежного курса. Кейсы и инвентарь доступны в Telegram Mini App. Сейчас всё работает в тестовом режиме.</p>`, '<button class="primary-button" data-modal="close">Понятно</button>'); break;
    case 'reset-confirm': if (backendMode) { showModal('Выйти из аккаунта?', '<p>Баланс и история сохраняются на сервере.</p>', '<button class="primary-button" data-modal="reset">Выйти</button><button class="text-link" data-modal="close">Отмена</button>'); break; } showModal('Начать демо заново?', '<p>Сбросим тестовые монеты и вернём экран входа.</p>', '<button class="primary-button" data-modal="reset">Сбросить демо</button><button class="text-link" data-modal="close">Отмена</button>'); break;
  }
  } catch (error) { notify(error.message); }
});
app.addEventListener('change', async event => {
  if (event.target.id === 'environment') { await setEnvironment(event.target.value); return; }
  if (event.target.id === 'scenario') await dispatch({ type: 'scenario', value: event.target.value });
});
modal.addEventListener('click', async event => {
  const button = event.target.closest('[data-modal]');
  if (!button || button.disabled) return;
  const action = button.dataset.modal;
  button.disabled = true;
  try {
    if (action === 'admin') await remote('admin');
    else if (action === 'telegram') await remote('telegram');
    else if (action === 'reset') { screen = 'home'; await dispatch({ type: 'reset' }); }
    modal.close();
  } catch (error) { modal.close(); notify(error.message); }
});
modal.addEventListener('click', event => { if (event.target === modal) { const r = modal.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) modal.close(); } });

function guestRemote() { return { ...initialState(), balanceMicro: 0, todayMicro: 0, history: [], remote: true, serverRateMicro: 0, sessionEarnedMicro: 0 }; }
function applyRemote(next) {
  if (next.auth === 'ready' && next.currency !== 'WATCH_COIN') throw new Error('Обновите backend: требуется экономика монет.');
  state = remoteCounterState(next, state);
}
async function refreshRemote() {
  if (refreshing) { refreshPending = true; return; }
  refreshing = true;
  try {
    if (state.auth !== 'ready') {
      if (await remote('pending')) {
        const result = await remote('poll');
        if (result.status !== 'ready') { if (state.auth !== 'channel') { state.auth = 'channel'; render(); } return; }
      }
    }
    const next = await remote('state');
    const mediaChanged = ['live','playing','visible','focused','audible','seeking','creator','title','pageUrl','platform'].some(key => state.media?.[key] !== next.media?.[key]);
    const eventsChanged = JSON.stringify(state.sessionEvents ?? []) !== JSON.stringify(next.sessionEvents ?? []);
    const important = eventsChanged || state.rewardMultiplier !== next.rewardMultiplier || state.channelMultiplier !== next.channelMultiplier || state.bonusChannel?.channel !== next.bonusChannel?.channel || mediaChanged || !!state.serverError !== !!next.serverError || state.reason !== next.reason || state.armed !== next.armed || state.otherInstallation !== next.otherInstallation || state.auth !== next.auth || state.running !== next.running || state.plan !== next.plan || state.scenario !== next.scenario || state.autoStart !== next.autoStart;
    applyRemote(next);
    if (important) render();
    else { paintRates(); if (!state.running) paintSessionCounter(false); }
  } catch (error) {
    if (state.auth === 'ready') { state.running = false; state.serverError = error.message; render(); }
  } finally { refreshing = false; if (refreshPending) { refreshPending = false; void refreshRemote(); } }
}
if (extension) chrome.runtime.onMessage.addListener((message, sender) => {
  if (backendMode && sender.id === chrome.runtime.id && message?.type === 'MD_STATE_CHANGED') void refreshRemote();
});
state = backendMode ? guestRemote() : settle(await read());
if (backendMode) {
  try { serverConfig = await remote('config'); } catch (error) { state.serverError = error.message; }
  await refreshRemote();
}
render();
await save();
let ticks = 0;
setInterval(() => {
  const previous = state.running, previousPlan = state.plan;
  if (!backendMode) state = settle(state);
  if (previous !== state.running || previousPlan !== state.plan) render();
  document.querySelectorAll('.balance-value').forEach(el => { el.textContent = money(state.balanceMicro); });
  document.querySelectorAll('.today-value').forEach(el => { el.textContent = money(state.todayMicro); });
  document.querySelectorAll('.timer').forEach(el => { el.textContent = sessionTime(state.elapsedMs); });

  refreshChannelsWhenDue();
  if (backendMode && ++ticks % 2 === 0) refreshRemote();
  else if (!backendMode && (++ticks % 5 === 0 || previous !== state.running)) save();
}, 1000);
addEventListener('pagehide', () => { if (!backendMode) { state = settle(state); save(); } });
