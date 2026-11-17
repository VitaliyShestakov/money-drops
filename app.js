import { environment, setEnvironment, remote } from './client.js';
import { BUILD_ENV, API_URL } from './runtime-config.js';
import { initialState, update, settle, isAuto, planInfo, rateMicro, PLANS, SCENARIOS, MICRO, MIN_WITHDRAW_MICRO, sessionTime, sessionMicro, sessionAmount, remoteCounterState } from './model.js';

const app = document.querySelector('#app');
const modal = document.querySelector('#modal');
const extension = location.protocol === 'chrome-extension:';
if (!extension) document.documentElement.dataset.preview = 'true';
const KEY = 'money-drops-demo-v1';
const productionBuild = BUILD_ENV === 'production';
const backendMode = await environment() !== 'demo';
let serverConfig = {}, refreshing = false, refreshPending = false;
let state, screen = 'home', writeQueue = Promise.resolve(), notificationTimer;
let counterTimer;
let channelData = null, channelLoading = false, channelError = '';
const factor = value => Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
const baseRate = () => backendMode ? (state.serverBaseRateMicro ?? 0) : rateMicro(state) / planInfo(state).multiplier;
const combinedMultiplier = () => backendMode ? (state.rewardMultiplier ?? planInfo(state).multiplier) : planInfo(state).multiplier;
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const money = value => (value / MICRO).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateMoney = value => (value / MICRO).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const escape = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const paths = {
  home: '<path d="m3 10 9-7 9 7v9a2 2 0 0 1-2 2h-4v-7H9v7H5a2 2 0 0 1-2-2z"/>',
  wallet: '<path d="M20 8V5a2 2 0 0 0-2-2H5a3 3 0 0 0 0 6h15v12H5a3 3 0 0 1-3-3V6"/><path d="M22 12h-6v5h6z"/><path d="M18 14.5h.01"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 4v7h7"/><path d="M12 7v5l3 2"/>',
  settings: '<path d="m9 3-1 3-3 1v3l-2 2 2 2v3l3 1 1 3h6l1-3 3-1v-3l2-2-2-2V7l-3-1-1-3z"/><circle cx="12" cy="12" r="3"/>',
  arrow: '<path d="M7 17 17 7M7 7h10v10"/>', back: '<path d="m14 5-7 7 7 7M7 12h13"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>', check: '<path d="m5 12 4 4L19 6"/>',
  pause: '<path d="M8 5v14M16 5v14"/>',
  play: '<path d="m8 4 12 8-12 8z"/>', stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  bolt: '<path d="m14 2-3 8h8L9 22l2-9H4z"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  headphones: '<path d="M3 14v-3a9 9 0 0 1 18 0v3"/><rect x="3" y="12" width="4" height="8" rx="2"/><rect x="17" y="12" width="4" height="8" rx="2"/>',
  eye: '<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  video: '<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>',
  telegram: '<path d="m22 3-5 18-6-6-4 3 1-7z"/><path d="m8 11 9-5-6 9"/>',
  twitch: '<path d="M5 2H2v16h5v4l4-4h6l5-5V2H5Z"/><path d="M9 6v6M16 6v6"/>',
  youtube: '<rect x="2" y="5" width="20" height="14" rx="5"/><path d="m10 9 5 3-5 3z"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v9h14v-9M12 8v13"/><path d="M12 8H8a3 3 0 1 1 3-3l1 3Zm0 0h4a3 3 0 1 0-3-3l-1 3Z"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  logout: '<path d="M9 3H4v18h5M9 12h13m-5-5 5 5-5 5"/>',
  refresh: '<path d="M20 7a9 9 0 1 0 1 9M20 2v6h-6"/>'
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.info}</svg>`;
const logo = '<img class="brand-icon" src="assets/icon.svg" width="34" height="34" alt="">';

async function read() {
  try {
    const stored = extension ? (await chrome.storage.local.get(KEY))[KEY] : JSON.parse(localStorage.getItem(KEY) || 'null');
    return stored?.version === 1 && SCENARIOS[stored.scenario] && Array.isArray(stored.history) ? stored : initialState();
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
    else if (['start','stop','autostart','withdraw'].includes(action.type)) {
      const value = action.type === 'autostart' ? { value: action.value } : action.type === 'withdraw' ? { wallet: action.wallet, requestKey: crypto.randomUUID() } : {};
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
  const titles = { wallet: 'Кошелёк', history: 'История', premium: 'Подписки', settings: 'Настройки', channels: 'Бонусные каналы' };
  return `<header class="app-header">${screen === 'home' ? `<div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>` : `<div class="page-heading"><button class="icon-button" data-screen="home" aria-label="На главную">${icon('back')}</button><h1>${titles[screen]}</h1></div>`}<div class="header-actions">${screen === 'home' ? `<a class="twitch-shortcut" href="https://www.twitch.tv/" target="_blank" rel="noopener noreferrer" title="Открыть главную Twitch" aria-label="Открыть главную Twitch">${icon('twitch')}<span>Twitch</span></a>` : ''}${environmentBadge()}${screen !== 'settings' ? `<button class="icon-button" data-screen="settings" aria-label="Настройки">${icon('settings')}</button>` : ''}</div></header>`;
}
function nav() {
  return `<nav class="bottom-nav" aria-label="Основная навигация">${[['home', 'Главная'], ['channels', 'Каналы'], ['wallet', 'Кошелёк'], ['history', 'История']].map(([key, title]) => `<button data-screen="${key}" ${screen === key ? 'aria-current="page"' : ''}>${icon(key === 'channels' ? 'twitch' : key)}<span>${title}</span>${screen === key ? '<i></i>' : ''}</button>`).join('')}</nav>`;
}
function balance(cls = '') { return `<span class="balance-value ${cls}">${money(state.balanceMicro)}</span><span class="currency">₽</span>`; }
function home() {
  const scenario = SCENARIOS[state.scenario];
  const active = state.running;
  const viewing = backendMode ? state.media : null;
  const currentPlatform = viewing?.platform || scenario.platform;
  const creator = viewing?.creator;
  const currentTitle = viewing?.title;

  const sessionStarted = backendMode ? state.armed : active;
  const playing = backendMode ? !!viewing?.playing : !['paused','offline'].includes(state.scenario);
  const visible = backendMode ? !!(viewing?.visible && viewing?.focused) : state.scenario !== 'hidden';
  const audible = backendMode ? !!viewing?.audible : state.scenario !== 'muted';
  let status = { kind:'idle', title:'Не запущено', reason:'Нажмите «Начать заработок»', icon:'play' };
  const paused = reason => ({ kind:'paused', title:'Пауза', reason, icon:'pause' });
  if (state.serverError) status = paused('Нет связи с сервером');
  else if (state.otherInstallation) status = paused('Сессия на другом устройстве');
  else if (sessionStarted || !backendMode) {
    if (backendMode && !viewing) status = paused('Откройте Twitch или YouTube');
    else if (!backendMode && state.scenario === 'offline') status = paused('Нет соединения');
    else if (!playing) status = paused('Видео на паузе');
    else if (!visible) status = paused('Вкладка неактивна');
    else if (!audible) status = paused('Выключен звук');
    else if (viewing?.seeking) status = paused('Перемотка видео');
    else if (active) status = { kind:'ok', title:'Всё ок', reason:'Начисления идут', icon:'check' };
    else if (sessionStarted) status = paused('Подтверждаем просмотр');
  }
  const conditions = `<div class="conditions" aria-label="Условия просмотра"><span class="${playing ? '' : 'invalid'}">${icon('video')}${playing ? 'Видео идёт' : backendMode && !viewing ? 'Видео не найдено' : 'Видео на паузе'}</span><span class="${visible ? '' : 'invalid'}">${icon('eye')}${visible ? 'Вкладка активна' : 'Вкладка неактивна'}</span><span class="${audible ? '' : 'invalid'}">${icon('headphones')}${audible ? 'Звук включён' : backendMode && !viewing ? 'Звук не проверен' : 'Звук выключен'}</span></div>`;
  const blocked = backendMode ? !!state.otherInstallation : !scenario.eligible;

  return `<section class="viewing-status status-${status.kind}" role="status" aria-live="polite" aria-atomic="true"><div class="status-summary"><span class="status-symbol">${icon(status.icon)}</span><strong class="status-title">${status.title}</strong><p class="session-caption status-reason">${status.reason}</p></div>${conditions}</section><section class="balance-card"><div class="balance-top"><span>${backendMode ? 'Тестовый баланс' : 'Ваш баланс'}</span><button class="plain-button" data-screen="wallet">Вывести ${icon('arrow')}</button></div><div class="balance-amount">${balance()}</div><div class="balance-bottom"><span class="today"><span class="trend-arrow">↗</span> +<span class="today-value">${money(state.todayMicro)}</span> ₽ <span>сегодня</span></span><span class="wallet-caption">Доступно к выводу</span></div><div class="balance-decoration" aria-hidden="true"></div></section>
  <div class="section-heading"><h2>Ваша сессия</h2></div>
  <section class="session-card ${active ? 'is-running' : ''}"><div class="session-platform"><span class="platform-icon ${currentPlatform === 'YouTube' ? 'is-youtube' : ''}">${icon(currentPlatform === 'YouTube' ? 'youtube' : 'twitch')}</span><div class="viewing-details"><strong class="viewing-creator" title="${escape(creator || currentPlatform)}">${escape(currentPlatform)}${creator ? ` · ${escape(creator)}` : ''}</strong><span class="viewing-tab" title="${escape(viewing?.pageUrl || '')}">${currentTitle ? escape(currentTitle) : active ? scenario.title : backendMode ? (state.reason === 'muted' ? 'Звук выключен' : state.reason === 'paused' ? 'Видео на паузе' : 'Ожидаем активный просмотр') : 'Демонстрация просмотра'}</span></div><span class="timer" aria-label="Время сессии">${sessionTime(state.elapsedMs)}</span></div>
  <div class="session-details"><div><span class="metric-label">Ставка сейчас <button class="inline-info" data-action="rate-info" aria-label="Как рассчитывается ставка">${icon('info')}</button></span><strong class="current-rate">≈ <span class="current-rate-value">${rateMoney(rateMicro(state))}</span> <small>₽/час</small>${combinedMultiplier() > 1 ? `<span class="rate-multiplier" title="Подписка ×${factor(planInfo(state).multiplier)} · канал ×${factor(state.channelMultiplier ?? 1)}">×${factor(combinedMultiplier())}</span>` : ''}</strong></div><div class="session-earned"><span class="metric-label">За сессию</span><strong class="session-counter"><span class="session-number" aria-hidden="true"></span><span class="session-value-a11y"></span><small>₽</small></strong></div></div>
  <button class="primary-button session-button ${active ? 'running-button' : ''}" data-action="${sessionStarted ? 'stop' : 'start'}" ${blocked ? 'disabled' : ''}>${icon(sessionStarted ? 'stop' : 'play')} ${sessionStarted ? 'Остановить' : 'Начать заработок'}${active ? '<span class="equalizer"><i></i><i></i><i></i></span>' : ''}</button>
  </section>
  <button class="upgrade-card" data-screen="premium"><span class="upgrade-symbol">${icon('bolt')}</span><span><strong>${planInfo(state).name === 'Буст' ? 'Буст подключён · ставка ×2' : isAuto(state) ? 'Автозапуск есть. Добавим Буст?' : 'Автозапуск или больше бонусов?'}</strong><span>${planInfo(state).name === 'Буст' ? 'Повышенная ставка и автозапуск сессий' : 'Авто · 99 ₽ / Буст ×2 · 299 ₽ за 30 дней'}</span></span>${icon('chevron')}</button>`;
}
function welcome() {
  if (state.auth === 'channel') return `<header class="welcome-header"><div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>${environmentBadge()}</header><main class="onboarding"><div class="step-label">ПОЧТИ ГОТОВО · ШАГ 2 ИЗ 2</div><div class="telegram-art">${icon('telegram')}</div><h1>Будем на связи</h1><p>Подпишитесь на канал Money Drops.<br>Там — обновления и всё о бонусах.</p><div class="channel-card">${logo}<div><strong>Money Drops</strong><span>Официальный канал проекта</span></div><span class="verified-badge">${icon('check')}</span></div><button class="${state.channelSubscribed ? 'secondary-button' : 'primary-button'}" data-action="join">${icon(state.channelSubscribed ? 'check' : 'telegram')}${state.channelSubscribed ? 'Вы подписаны' : 'Подписаться на канал'}</button><button class="${state.channelSubscribed ? 'primary-button' : 'secondary-button'}" data-action="verify">${icon('check')}Проверить подписку</button><p class="demo-footnote">${backendMode ? 'Подтвердите вход в боте и вернитесь в расширение.' : 'В демо подписка имитируется.<br>Telegram не открывается.'}</p></main><footer class="welcome-footer"><button class="text-link" data-action="reset-login">Вернуться назад</button></footer>`;
  return `<header class="welcome-header"><div class="brand">${logo}<span>money<span class="brand-light">drops</span></span></div>${environmentBadge()}</header><main class="welcome"><div class="hero-orbit" aria-hidden="true"><div class="orbit orbit-one"></div><div class="orbit orbit-two"></div><span class="floating-platform float-twitch">${icon('twitch')}</span><span class="floating-platform float-youtube">${icon('youtube')}</span><span class="orbit-star star-one">✦</span><span class="orbit-star star-two">✦</span><img src="assets/icon.svg" class="hero-drop" alt="" width="108" height="108"><span class="hero-pill">${icon('bolt')}Ваше время — с бонусом</span></div><div class="eyebrow">СМОТРИТЕ ПРИВЫЧНОЕ</div><h1>Любимый контент.<br><span>Приятные бонусы.</span></h1><p>Смотрите Twitch и YouTube —<br>получайте денежные бонусы за просмотр.</p><button class="primary-button telegram-button" data-action="login">${icon('telegram')}Войти через Telegram${icon('arrow')}</button><span class="no-password">Без паролей. Всего пара нажатий.</span></main><footer class="welcome-footer"><span>${icon('lock')}${backendMode ? (state.serverError || (productionBuild ? 'Тестовые начисления · реальные выплаты не подключены' : 'Dev-стенд · только тестовые начисления')) : 'Демо: вход и начисления имитируются'}</span></footer>`;
}
function wallet() {
  const pending = state.withdrawals.find(item => item.status === 'pending');
  return `<section class="wallet-balance"><span class="eyebrow">ДОСТУПНО К ВЫВОДУ</span><div class="balance-amount">${balance()}</div><span class="reserved-label">В обработке: ${money(state.reservedMicro)} ₽</span></section>${pending ? `<div class="notice success-notice">${icon('check')}<div><strong>Демо-заявка создана</strong><p>${money(pending.amountMicro)} ₽ зарезервировано. Настоящего перевода не будет.</p></div></div>` : ''}<section class="panel"><div class="section-heading"><h2>Получить бонусы</h2><span class="small-badge">от 10 ₽</span></div><label class="field-label" for="wallet-number">Кошелёк ЮMoney</label><div class="input-wrap"><span class="yoomoney-mark">Ю</span><input id="wallet-number" name="wallet" inputmode="numeric" autocomplete="off" maxlength="20" placeholder="4100 1234 5678 90" aria-describedby="wallet-help wallet-error"></div><p id="wallet-help" class="field-hint">Номер начинается с 4100. Комиссия — за наш счёт.</p><p id="wallet-error" class="field-error" role="alert"></p><button class="primary-button" data-action="withdraw" ${state.balanceMicro < MIN_WITHDRAW_MICRO || pending ? 'disabled' : ''}>${icon('arrow')}Вывести ${money(state.balanceMicro)} ₽</button></section><div class="help-list"><span>${icon('history')}Обработка — до 5 рабочих дней</span><span>${icon('wallet')}Одна заявка за 30 дней</span><span>${icon('lock')}Баланс сохраняется между сессиями</span></div><p class="demo-footnote">Это демонстрационный кошелёк.<br>Заявка не отправляется в платёжный сервис.</p>`;
}
function history() {
  return `<div class="history-summary"><div><span class="metric-label">Всего начислено</span><strong>${money(state.totalEarnedMicro ?? state.balanceMicro + state.reservedMicro)} <small>₽</small></strong></div><span class="history-summary-icon">${icon('history')}</span></div><div class="section-heading"><h2>Операции</h2><span class="muted">${state.history.length}</span></div>${state.history.length ? `<div class="history-list">${state.history.map(item => `<article class="history-row"><span class="transaction-icon ${item.type === 'withdrawal' ? 'transaction-withdraw' : ''}">${icon(item.type === 'withdrawal' ? 'arrow' : item.type === 'gift' ? 'gift' : item.platform === 'YouTube' ? 'youtube' : 'twitch')}</span><div class="transaction-description"><strong>${item.type === 'withdrawal' ? 'Заявка на вывод' : item.type === 'gift' ? 'Стартовый демобаланс' : `Просмотр ${item.platform}`}</strong><span>${item.type === 'withdrawal' ? (item.status === 'test_paid' ? 'Тестовая выплата' : item.status === 'rejected' ? 'Отклонено, баланс возвращён' : 'В обработке') : new Date(item.at).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span></div><strong class="transaction-amount ${item.type === 'withdrawal' ? '' : 'positive'}">${item.type === 'withdrawal' ? '−' : '+'}${money(item.amountMicro)} <small>₽</small></strong></article>`).join('')}</div>` : `<div class="empty-state">${icon('history')}<h2>Здесь появятся бонусы</h2><p>Запустите первую сессию просмотра.</p></div>`}<div class="notice subdued-notice">${icon('info')}<p>${backendMode ? 'Подтверждённые операции сервера. Только тестовые ₽.' : 'Операции показаны на демонстрационных данных.'}</p></div>`;
}
function premium() {
  const current = planInfo(state);
  const standardRate = baseRate();
  return `<section class="plans-intro"><span class="eyebrow">MONEY DROPS · ПОДПИСКИ</span><h2>Выберите свой <span>режим.</span></h2><p>Выберите свой режим просмотра.</p></section>
  <div class="subscription-plans">${['auto', 'boost'].map(key => {
    const plan = PLANS[key];
    const selected = current === plan;
    const included = key === 'auto' && current === PLANS.boost;
    return `<section class="subscription-plan ${key === 'boost' ? 'boost-plan' : ''}" data-tier="${key}">
      <div class="plan-heading"><span class="plan-symbol">${icon('bolt')}</span><div><h3>${plan.name}</h3><span>${key === 'boost' ? 'Автозапуск + повышенная ставка' : 'Сессии запускаются сами'}</span></div><span class="plan-badge">${selected ? 'Активен' : key === 'boost' ? 'Ставка ×2' : 'Базовая ставка'}</span></div>
      <div class="plan-benefits"><span>${icon('check')}Автозапуск и возобновление</span><span>${icon('check')}${key === 'boost' ? `Повышение ×2 · сейчас ${rateMoney(standardRate*2)} ₽/час` : `Базовая ставка · ${rateMoney(standardRate)} ₽/час`}</span></div>
      <div class="plan-bottom"><div class="plan-price"><strong>${plan.price} <small>₽</small></strong><span>/ 30 дней</span></div><button class="${key === 'boost' ? 'primary-button' : 'secondary-button'} plan-select" data-action="subscribe" data-plan="${key}" ${selected || included ? 'disabled' : ''}>${selected ? 'Подключено' : included ? 'Включён в Буст' : 'Выбрать'}${selected || included ? icon('check') : icon('arrow')}</button></div>
    </section>`;
  }).join('')}</div>
  <p class="plans-disclaimer">Бонус канала умножается на подписку: канал ×1,5 и Буст ×2 дают ×3. Без автопродления. Ставка зависит от общего фонда; окупаемость подписки не гарантируется.</p><p class="demo-footnote">${backendMode ? 'Оплата пока не подключена.' : 'Демо-подключение без оплаты и списаний.'}</p>`;
}
function channels() {
  const rows = channelData?.channels || [];
  const content = channelLoading && !channelData ? '<div class="empty-state" role="status"><h2>Загружаем каналы…</h2></div>' : rows.length ? `<div class="bonus-channel-list">${rows.map(channel => `<a class="bonus-channel-card" href="${escape(channel.url)}" target="_blank" rel="noopener noreferrer"><span class="platform-icon">${icon('twitch')}</span><div class="bonus-channel-details"><strong>${escape(channel.displayName)}</strong><span>Twitch · ${escape(channel.channel)}</span><span class="bonus-channel-rate" data-multiplier="${channel.multiplier}">≈ ${rateMoney(channelRate(channel.multiplier))} ₽/час</span></div><span class="bonus-channel-factor">×${factor(channel.multiplier)}</span>${icon('arrow')}</a>`).join('')}</div>` : `<div class="empty-state">${icon('twitch')}<h2>${channelError ? 'Не удалось загрузить' : 'Скоро здесь будут каналы'}</h2><p>${channelError ? 'Проверьте соединение и обновите список.' : backendMode ? 'Каналы с повышенной ставкой появятся здесь.' : 'Список загружается с сервера в Dev-режиме.'}</p></div>`;
  return `<section class="channels-intro"><span class="eyebrow">СМОТРИТЕ С БОНУСОМ</span><h2>Знакомые стримы.<br><span>Ставка выше.</span></h2><p>У этих Twitch-каналов действует дополнительный коэффициент к ставке просмотра.</p></section><div class="section-heading"><h2>Каналы с повышенной ставкой</h2><button class="icon-button" data-action="reload-channels" aria-label="Обновить список каналов" ${channelLoading ? 'disabled' : ''}>${icon('refresh')}</button></div>${channelError && rows.length ? '<p class="field-error" role="alert">Не удалось обновить список. Показаны последние данные.</p>' : ''}${content}<div class="notice subdued-notice">${icon('bolt')}<p>${planInfo(state).multiplier === 2 ? 'У вас Буст ×2. Ставки в списке уже учитывают подписку.' : 'Канал ×1,5 и Буст ×2 дают итог ×3.'}</p></div><p class="plans-disclaimer">Ставки приблизительные и зависят от общего фонда и нагрузки. Повышение действует при активном просмотре выбранного канала.</p>`;
}
function channelRate(multiplier) {
  return Math.floor((state.serverBaseRateMicro ?? channelData?.baseRateMicro ?? baseRate()) * planInfo(state).multiplier * Math.round(multiplier * 1000) / 1000);
}
async function loadChannels() {
  if (channelLoading) return;
  if (!backendMode) { channelData = { channels: [] }; if (screen === 'channels') render(); return; }
  channelLoading = true; channelError = '';
  if (screen === 'channels') render();
  try { channelData = await remote('channels'); }
  catch (error) { channelError = error.message; }
  finally { channelLoading = false; if (screen === 'channels' && state.auth === 'ready') render(); }
}
function paintRates() {
  const node = document.querySelector('.current-rate-value');
  if (node) node.textContent = rateMoney(rateMicro(state));
  document.querySelectorAll('.bonus-channel-rate').forEach(node => { node.textContent = `≈ ${rateMoney(channelRate(Number(node.dataset.multiplier)))} ₽/час`; });
}
function settings() {
  return `<div class="profile-card"><span class="avatar">MD<span></span></span><div><strong>${escape(state.profile?.name || 'Демо-пользователь')}</strong><span>Аккаунт Telegram · подключён</span></div><span class="small-badge">${planInfo(state).name}</span></div><section class="panel settings-panel"><div class="setting-row"><div><strong>Автозапуск сессий</strong><span>${isAuto(state) ? 'При подходящих условиях просмотра' : 'Доступен в «Авто» и «Бусте»'}</span></div><button class="toggle" role="switch" aria-label="Автозапуск сессий" aria-checked="${isAuto(state) && state.autoStart}" data-action="toggle-auto" ${!isAuto(state) ? 'disabled' : ''}><span></span></button></div>${!isAuto(state) ? `<button class="setting-link" data-screen="premium">Выбрать «Авто» или «Буст» ${icon('chevron')}</button>` : `<p class="field-hint">«${planInfo(state).name}» до ${new Date(state.planUntil).toLocaleDateString('ru-RU')}.</p>`}</section>${backendMode ? `<div class="section-heading"><h2>${productionBuild ? 'Аккаунт' : 'Dev-стенд'}</h2><span class="small-badge">Тестовые ₽</span></div><p class="settings-description">Вход, баланс и тариф хранятся на сервере. Просмотр определяется на страницах Twitch и YouTube.</p>${productionBuild ? '' : '<button class="secondary-button" data-action="dev-admin">Открыть dev-админку</button>'}<button class="secondary-button reset-button" data-action="reset-confirm">Выйти из аккаунта</button>` : `<div class="section-heading"><h2>Демонстрационные сценарии</h2><span class="small-badge">Демо</span></div><p class="settings-description">Переключайте условия и проверяйте поведение интерфейса. Реальные вкладки не отслеживаются.</p><label class="field-label" for="scenario">Состояние просмотра</label><div class="select-wrap"><select id="scenario">${Object.entries(SCENARIOS).map(([key, value]) => `<option value="${key}" ${state.scenario === key ? 'selected' : ''}>${key === 'twitch' ? 'Twitch · трансляция идёт' : key === 'youtube' ? 'YouTube · видео идёт' : value.title}</option>`).join('')}</select>${icon('chevron')}</div><button class="secondary-button reset-button" data-action="reset-confirm">${icon('refresh')}Сбросить демоданные</button>`}
${productionBuild ? '' : `<label class="field-label environment-label" for="environment">Окружение</label><select id="environment"><option value="demo" ${!backendMode?'selected':''}>Визуальная демка</option><option value="development" ${backendMode?'selected':''}>Dev-стенд · ${escape(new URL(API_URL).host)}</option></select>`}<div class="settings-footer">${logo}<div><strong>Money Drops</strong><span>${productionBuild ? 'Версия 0.2.0 · Prod' : backendMode ? 'Версия 0.2.0 · Dev-стенд' : 'Версия 0.2.0 · Демо'}</span></div></div>`;
}
function render() {
  app.innerHTML = state.auth !== 'ready' ? welcome() : `${header()}<main class="app-content screen-${screen}${backendMode ? ' remote-screen' : ''}" tabindex="-1">${({ home, wallet, history, premium, settings, channels })[screen]()}</main>${nav()}`;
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
      column.className = 'counter-digit' + (index > value.indexOf(',') + 2 ? ' counter-subkopeck' : '');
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
      const duration = Math.min(90, Math.max(25, 2_700_000 / Math.max(1, rateMicro(state))));
      const animation = track.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(-1.2em)' }], { duration, easing: 'linear', fill: 'forwards' });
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
    case 'subscribe': {
      if (productionBuild) { showModal('Подписки', '<p>Оплата пока не подключена. Покупка подписок недоступна.</p>', '<button class="primary-button" data-modal="close">Понятно</button>'); break; }
      if (backendMode) { showModal('Тестовые подписки', '<p>На dev-стенде тариф выдаёт администратор. Оплата отключена.</p>', '<button class="primary-button" data-modal="admin">Открыть dev-админку</button><button class="text-link" data-modal="close">Закрыть</button>'); break; }
      const selected = button.dataset.plan || 'auto';
      const plan = PLANS[selected];
      if (!plan?.automatic) return;
      showModal(`Включить «${plan.name}» в демо?`, `<p>В настоящей версии — ${plan.price} ₽ за 30 дней.${selected === 'boost' ? ' Автозапуск и ставка ×2: сейчас 0,06 ₽/час.' : ' Автозапуск с базовой ставкой.'}</p><p>Сейчас включим демонстрационный режим без оплаты. Новый тариф действует только на следующие начисления.</p>`, `<button class="primary-button" data-modal="subscribe" data-plan="${selected}">Включить демо-подписку</button><button class="text-link" data-modal="close">Позже</button>`);
      break;
    }
    case 'toggle-auto': await dispatch({ type: 'autostart', value: !state.autoStart }); break;
    case 'rate-info': showModal('Почему ставка меняется?', `<p>Общий фонд распределяется между активными зрителями. Чем больше засчитываемых просмотров, тем меньше базовая ставка.</p><p>База ${rateMoney(baseRate())} ₽/час × подписка ${factor(planInfo(state).multiplier)} × канал ${factor(state.channelMultiplier ?? 1)} = <strong>≈ ${rateMoney(rateMicro(state))} ₽/час</strong>.</p><p>Каналы с повышенной ставкой доступны в разделе «Каналы». ${backendMode ? 'Ставку и баланс подтверждает сервер. Начисления пока тестовые.' : 'Начисления имитируются.'}</p>`, '<button class="primary-button" data-modal="close">Понятно</button>'); break;
    case 'withdraw': {
      const input = document.querySelector('#wallet-number');
      const walletNumber = input.value.replace(/\s/g, '');
      if (!/^4100\d{7,16}$/.test(walletNumber)) {
        document.querySelector('#wallet-error').textContent = 'От 11 до 20 цифр. Номер начинается с 4100.';
        input.setAttribute('aria-invalid', 'true'); input.focus(); return;
      }
      showModal('Создать демо-заявку?', `<p>Сумма: <strong>${money(state.balanceMicro)} ₽</strong><br>Кошелёк: <strong>•••• ${escape(walletNumber.slice(-4))}</strong></p><p>Сумма будет зарезервирована в демо. Настоящий перевод не выполняется.</p>`, `<button class="primary-button" data-modal="withdraw" data-wallet="${escape(walletNumber)}">Подтвердить демо-вывод</button><button class="text-link" data-modal="close">Отмена</button>`);
      break;
    }
    case 'reset-confirm': if (backendMode) { showModal('Выйти из аккаунта?', '<p>Баланс и история сохраняются на сервере.</p>', '<button class="primary-button" data-modal="reset">Выйти</button><button class="text-link" data-modal="close">Отмена</button>'); break; } showModal('Начать демо заново?', '<p>Сбросим демонстрационный баланс, подписку, сессию и историю заявок. Вы вернётесь на экран входа.</p>', '<button class="primary-button" data-modal="reset">Сбросить демо</button><button class="text-link" data-modal="close">Отмена</button>'); break;
  }
  } catch (error) { notify(error.message); }
});
app.addEventListener('change', async event => {
  if (event.target.id === 'environment') { await setEnvironment(event.target.value); return; }
  if (event.target.id === 'scenario') await dispatch({ type: 'scenario', value: event.target.value });
});
app.addEventListener('input', event => {
  if (event.target.id === 'wallet-number') {
    event.target.removeAttribute('aria-invalid'); document.querySelector('#wallet-error').textContent = '';
  }
});
modal.addEventListener('click', async event => {
  const button = event.target.closest('[data-modal]');
  if (!button || button.disabled) return;
  const action = button.dataset.modal;
  button.disabled = true;
  try {
    if (action === 'admin') await remote('admin');
    else if (action === 'subscribe') { await dispatch({ type: 'subscribe', plan: button.dataset.plan || 'auto' }); notify('Демо-подписка включена. Деньги не списаны.'); }
    else if (action === 'withdraw') { await dispatch({ type: 'withdraw', wallet: button.dataset.wallet }); notify('Демо-заявка создана. Настоящего перевода не будет.'); }
    else if (action === 'reset') { screen = 'home'; await dispatch({ type: 'reset' }); }
    modal.close();
  } catch (error) { modal.close(); notify(error.message); }
});
modal.addEventListener('click', event => { if (event.target === modal) { const r = modal.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) modal.close(); } });

function guestRemote() { return { ...initialState(), balanceMicro: 0, todayMicro: 0, history: [], remote: true, serverRateMicro: 0, sessionEarnedMicro: 0 }; }
function applyRemote(next) {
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
    const mediaChanged = ['playing','visible','focused','audible','seeking','creator','title','pageUrl','platform'].some(key => state.media?.[key] !== next.media?.[key]);
    const important = state.channelMultiplier !== next.channelMultiplier || state.bonusChannel?.channel !== next.bonusChannel?.channel || mediaChanged || !!state.serverError !== !!next.serverError || state.reason !== next.reason || state.armed !== next.armed || state.otherInstallation !== next.otherInstallation || state.auth !== next.auth || state.running !== next.running || state.plan !== next.plan || state.scenario !== next.scenario || state.autoStart !== next.autoStart;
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

  if (backendMode && ++ticks % 2 === 0) refreshRemote();
  else if (!backendMode && (++ticks % 5 === 0 || previous !== state.running)) save();
}, 1000);
addEventListener('pagehide', () => { if (!backendMode) { state = settle(state); save(); } });
