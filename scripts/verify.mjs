import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './cdp.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const debug = process.env.MONEY_DROPS_DEBUG_URL || 'http://127.0.0.1:9237';
const preview = process.env.MONEY_DROPS_URL || 'http://127.0.0.1:8012';
const key = 'money-drops-coins-demo-v2';
await mkdir(resolve(root, '.qa'), { recursive: true });
const report = { checks: [], layouts: [], extension: {}, screenshots: [] };
const browser = await connect();
const check = (value, label) => { assert.ok(value, label); report.checks.push(label); };
const js = code => browser.evaluate(code);
const click = selector => js(`document.querySelector(${JSON.stringify(selector)}).click()`);
async function eventually(expression) {
  const end = Date.now() + 5000;
  do { if (await js(expression)) return; await new Promise(r => setTimeout(r, 40)); } while (Date.now() < end);
  throw new Error(`UI condition timed out: ${expression}`);
}
async function withDemoStorage(source, ready) {
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source });
  try {
    await browser.navigate(await js('location.href'));
    await eventually(ready);
  } finally { await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
}
async function setDemo(overrides) {
  await withDemoStorage(`(async () => {
    const key = ${JSON.stringify(key)};
    const extension = location.protocol === 'chrome-extension:';
    const stored = extension ? (await chrome.storage.local.get(key))[key] : JSON.parse(localStorage.getItem(key) || 'null');
    const next = { ...stored, ...${JSON.stringify(overrides)} };
    if (extension) await chrome.storage.local.set({ [key]: next });
    else localStorage.setItem(key, JSON.stringify(next));
  })()`, '!!document.querySelector(".watch-balance")');
}
async function resetDemo() {
  await withDemoStorage(`(async () => {
    if (location.protocol === 'chrome-extension:') await chrome.storage.local.remove(${JSON.stringify(key)});
    else localStorage.removeItem(${JSON.stringify(key)});
  })()`, '!!document.querySelector("[data-action=login]")');
}
async function screenshot(name) {
  await js('document.fonts.ready');
  await js('document.querySelector("#notifications").classList.remove("visible")');
  await browser.screenshot(resolve(root, `.qa/${name}.png`));
  report.screenshots.push(`${name}.png`);
}
async function layout(label) {
  const metrics = await js(`(() => {
    const app = document.querySelector('#app'), main = document.querySelector('main');
    const header = app.querySelector('.app-header');
    const first = main?.querySelector('.channel-search-row') ?? main?.firstElementChild;
    const status = main?.querySelector('.viewing-status');
    const bounds = node => node.getBoundingClientRect();
    return { width: innerWidth, appWidth: app.getBoundingClientRect().width, horizontal: app.scrollWidth > app.clientWidth,
      mainHeight: main?.clientHeight, mainContentHeight: main?.scrollHeight,
      topInset: header && first ? first.getBoundingClientRect().top - header.getBoundingClientRect().bottom : null,
      expectedInset: parseFloat(getComputedStyle(app).getPropertyValue('--screen-top-inset')),
      clipped: [...document.querySelectorAll('button,strong,h1,h2,input,select,.condition-label,.condition-value,.status-reason')].filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 2).map(e => ({text:e.textContent.slice(0,60), width:e.clientWidth, scroll:e.scrollWidth})),
      wrappedConditions: [...document.querySelectorAll('.condition-value')].some(e => e.getBoundingClientRect().height > parseFloat(getComputedStyle(e).lineHeight) + 1),
      splitStatus: status && bounds(status.querySelector('.status-summary')).right <= bounds(status.querySelector('.conditions')).left
        && bounds(status.querySelector('.status-symbol')).width === 32,
      checksAligned: [...document.querySelectorAll('.condition')].every(row => {
        const icon = bounds(row.querySelector('.icon')), label = bounds(row.querySelector('dt')), value = bounds(row.querySelector('dd'));
        return icon.right <= label.left && label.right <= value.left && value.right <= bounds(row).right
          && Math.abs((icon.top + icon.bottom) - (value.top + value.bottom)) <= 2;
      }),
      loadedFonts: document.fonts.check('12px Onest') };
  })()`);
  report.layouts.push({ label, ...metrics });
  check(!metrics.horizontal && metrics.clipped.length === 0 && !metrics.wrappedConditions, `No horizontal overflow, clipped controls or wrapped status values: ${label}`);
  const statusLayout = label.startsWith('home/') || label.startsWith('status/') || label === 'extension/380';
  if (statusLayout) check(metrics.splitStatus && metrics.checksAligned, `Status summary and checks align side by side: ${label}`);
  check(metrics.loadedFonts, `Local fonts loaded: ${label}`);
  if (metrics.topInset !== null) check(Math.abs(metrics.topInset - metrics.expectedInset) <= 1, `Shared top inset: ${label}`);
  if (statusLayout) check(metrics.mainContentHeight <= metrics.mainHeight + 1, `Home fits without outer scrolling: ${label}`);
}

async function verifyViewingStates() {
  const media = {
    live: true, twitchAuthenticated: true, playing: true, visible: true, focused: true, audible: true, seeking: false,
    creator: 'nix', contentKey: '/nix', platform: 'Twitch',
  };
  const playable = ['Идёт', 'Активна', 'Включён'];
  const unknown = ['Нет данных', 'Нет данных', 'Нет данных'];
  const states = [
    ['active', 'ok', 'Начисления идут', playable, { running: true }],
    ['confirming', 'waiting', 'Проверяем эфир', playable],
    ['no-viewing', 'idle', 'Нет просмотра', ['Нет видео', ...unknown.slice(1)], { armed: false, media: null }],
    ['closed', 'paused', 'На паузе', ['Нет видео', ...unknown.slice(1)], { media: null }],
    ['other-device', 'paused', 'Другое устройство', playable, { otherInstallation: true }],
    ['not-live', 'paused', 'На паузе', ['Не открыт', ...playable.slice(1)], { media: { ...media, live: false } }],
    ['recording', 'paused', 'На паузе', ['Запись', ...playable.slice(1)], { media: { ...media, live: false, contentKey: '/videos/123' } }],
    ['clip', 'paused', 'На паузе', ['Клип', ...playable.slice(1)], { media: { ...media, live: false, contentKey: '/nix/clip/Test' } }],
    ['video-paused', 'paused', 'На паузе', ['На паузе', ...playable.slice(1)], { media: { ...media, playing: false } }],
    ['inactive', 'paused', 'На паузе', ['Идёт', 'Неактивна', 'Включён'], { media: { ...media, focused: false } }],
    ['muted', 'paused', 'На паузе', ['Идёт', 'Активна', 'Выключен'], { media: { ...media, audible: false } }],
    ['seeking', 'paused', 'На паузе', ['Перемотка', ...playable.slice(1)], { media: { ...media, seeking: true } }],
    ['server-error', 'error', 'Нет связи', unknown, { serverError: true }],
    ['twitch-login', 'error', 'Вход в Twitch', playable, { media: { ...media, twitchAuthenticated: false } }],
  ];
  const snapshots = Object.fromEntries(states.map(([code, , , , changes]) => [code, {
    auth: 'ready', currency: 'WATCH_COIN', armed: true, running: false, profile: { name: 'Viewer' },
    plan: 'free', serverBaseRateMicro: 100_000_000, serverRateMicro: 100_000_000,
    balanceMicro: 1_880_300_000, todayMicro: 12_840_000, sessionEarnedMicro: 1_300_000,
    sessionId: 'viewing-fixture', elapsedMs: 47_108, settledAt: Date.now(), scenario: 'twitch', history: [], sessions: [], media,
    ...changes,
  }]));
  const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const snapshots = ${JSON.stringify(snapshots)};
    const state = snapshots[new URL(location.href).searchParams.get('status')];
    if (state) window.fetch = async url => Response.json(String(url).endsWith('/v1/me') ? state : {});
  ` });
  try {
    for (const width of [380, 320]) {
      await browser.viewport(width, 476);
      for (const [code, kind, title, values] of states) {
        await browser.navigate(new URL(`/popup.html?mode=dev&status=${code}`, preview).href);
        await eventually('!!document.querySelector(".viewing-status")');
        const actual = await js(`(() => {
          const status = document.querySelector('.viewing-status');
          return { kind: status.classList.contains('status-${kind}'), title: status.querySelector('h2').textContent,
            signIn: !!status.querySelector('[data-action=twitch-login]'),
            values: [...status.querySelectorAll('dd')].map(value => value.textContent) };
        })()`);
        assert.deepEqual(actual, { kind: true, title, signIn: code === 'twitch-login', values }, `${code}/${width}`);
        await layout(`status/${code}/${width}`);
        if (width === 380 && ['active', 'muted', 'twitch-login'].includes(code)) await screenshot(`status-${code}`);
      }
    }
  } finally { await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }
  check(true, 'All remote viewing states render the correct summary, conditions and sign-in action');
}
async function protocol(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let count = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (!message.id) return;
    const p = pending.get(message.id);
    if (!p) return;
    pending.delete(message.id); clearTimeout(p.timer);
    message.error ? p.reject(new Error(JSON.stringify(message.error))) : p.resolve(message.result);
  };
  return {
    send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++count; const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)); }, 10000); pending.set(id, { resolve, reject, timer }); socket.send(JSON.stringify({ id, method, params })); }); },
    close() { socket.close(); }
  };
}

try {
  await browser.viewport(380, 580);
  await browser.media('dark');
  await browser.navigate(preview);
  await eventually('!!document.querySelector(".welcome,.onboarding,.watch-balance")');
  // Rasterize the repo-native SVG using Chrome, so the packaged icons need no external dependencies.
  const icons = await js(`(async () => {
    const img = new Image(); img.src = 'assets/icon.svg'; await img.decode();
    return [16,32,48,128].map(size => { const c = document.createElement('canvas'); c.width = c.height = size; c.getContext('2d').drawImage(img,0,0,size,size); return { size, data: c.toDataURL('image/png').split(',')[1] }; });
  })()`);
  for (const entry of icons) await writeFile(resolve(root, `assets/icon-${entry.size}.png`), Buffer.from(entry.data, 'base64'));
  check(icons.length === 4, 'Chrome rasterized four extension icons');
  if (await js('!!document.querySelector(".watch-balance")')) {
    await resetDemo();
  } else if (await js('!!document.querySelector(".onboarding")')) await click('[data-action=reset-login]');
  await eventually('!!document.querySelector("[data-action=login]")');
  await browser.navigate(preview);
  await eventually('!!document.querySelector("[data-action=login]")');
  await screenshot('01-welcome'); await layout('welcome/380');
  await browser.send('Page.bringToFront');
  await js('document.body.tabIndex=-1;document.body.focus()');
  for (let i=0;i<3;i++) {
    await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', windowsVirtualKeyCode: 9 });
    await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', windowsVirtualKeyCode: 9 });
    if (await js('document.activeElement.dataset.action === "login"')) break;
  }
  check(await js('document.activeElement.dataset.action === "login"'), 'Telegram sign-in is reachable with keyboard Tab');
  await browser.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await browser.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
  await eventually('!!document.querySelector("[data-action=verify]")');
  await click('[data-action=verify]');
  check(await js('document.querySelector("#notifications").textContent.includes("Сначала")'), 'Channel verification requires demo subscription');
  await click('[data-action=join]'); await click('[data-action=verify]');
  await eventually('!!document.querySelector(".watch-balance")');
  await screenshot('02-home'); await layout('home/380');
  check(await js('document.querySelector(".balance-value").textContent === "0,00"'),'Fresh coin demo never imports archived rubles');
  check(await js('!!document.querySelector(".status-ok") && !document.querySelector("[data-action=start], [data-action=stop], [data-action=toggle-auto]")'),'Eligible Free viewing starts automatically without playback controls');
  check(await js('!document.querySelector("[data-screen=wallet], [data-screen=premium], [data-action=withdraw]")'),'Extension exposes viewing, channels and settings');
  check(await js(`(() => {
    const header = document.querySelector('.app-header');
    const telegram = header.querySelector('a.header-shortcut');
    const shop = header.querySelector('button.header-shortcut');
    const avatar = header.querySelector('.user-avatar');
    if (!telegram || !shop || !avatar) return false;
    const a = telegram.getBoundingClientRect(), b = shop.getBoundingClientRect(), profile = avatar.getBoundingClientRect();
    return header.querySelectorAll('.header-shortcut').length === 2
      && telegram.href === 'https://t.me/money_drops_dev_app' && telegram.target === '_blank'
      && shop.dataset.action === document.querySelector('.telegram-card').dataset.action
      && a.width === b.width && a.height === b.height && a.top === b.top
      && profile.top === a.top && profile.height === a.height && !header.textContent.includes('Free')
      && !header.querySelector('.demo-label, [data-action=environment]');
  })()`),'The header has aligned shortcuts and a profile avatar without a plan label');
  check(await js(`[...document.querySelectorAll('.bottom-nav button')].map(button => button.dataset.screen).join() === 'home,channels,history,settings'`), 'Navigation contains the four screen tabs');
  await click('.bottom-nav [data-screen=channels]');
  await eventually('!!document.querySelector(".screen-channels")');
  await click('.bottom-nav [data-screen=home]');
  await eventually('!!document.querySelector(".is-running")');
  await new Promise(r=>setTimeout(r,1200));
  check(await js('Number(document.querySelector(".session-number").dataset.value.replace(",","."))>0'),'Coin session counter advances');
  check(await js('document.querySelector(".status-ok .status-title").textContent === "Начисления идут"'),'Healthy playback shows the green accrual status');
  check(await js('document.querySelectorAll(".status-ok .conditions > .condition-ok").length === 3'),'The status shows all three verified viewing checks');
  await screenshot('03-coins-running');
  check(await js('!document.querySelector(".screen-home .session-entry")'),'Home keeps the session controls outside history');
  await click('.bottom-nav [data-screen=history]');
  check(await js('!!document.querySelector(".session-entry.is-current time")'),'The history tab displays the current session');
  await click('.app-header .user-avatar');
  check(await js('!!document.querySelector(".screen-settings") && !!document.querySelector(".bottom-nav [data-screen=settings][aria-current=page]")'),'Profile avatar opens Settings and selects the Settings tab');
  check(await js('!document.querySelector("#environment, [data-action=environment]")'),'Settings has no Dev / Demo switch');
  check(await js('!document.querySelector("[data-action=toggle-auto], .settings-toggle")'),'Settings has no autostart switch');
  await click('.bottom-nav [data-screen=home]');
  await setDemo({ scenario: 'muted' });
  check(await js('document.querySelector(".status-paused .status-title").textContent === "На паузе" && document.querySelector(".status-reason").textContent.includes("звук") && document.querySelector(".condition-warning .condition-value").textContent === "Выключен"'),'Muted viewing shows an actionable pause hint and highlights the sound check');
  await screenshot('04-coins-paused');
  await click('.bottom-nav [data-screen=history]');
  check(await js('document.querySelectorAll(".session-entry").length===1 && !document.querySelector(".session-entry.is-current") && Number(document.querySelector(".entry-amount").firstChild.textContent.replace(",", ".")) > 0'),'The ended viewing session retains its earned coins and duration');
  await screenshot('03-session-history');
  await click('.bottom-nav [data-screen=home]');
  await setDemo({ scenario: 'twitch' });
  await eventually('!!document.querySelector(".is-running")');
  await setDemo({ scenario: 'offline' });
  check(await js('document.querySelector(".status-error .status-title").textContent === "Нет соединения"'),'A lost connection shows a red error status');
  check(await js('[...document.querySelectorAll(".condition-unknown .condition-value")].filter(value => value.textContent === "Нет данных").length === 3'),'A lost connection shows that each viewing check lacks data');
  await screenshot('04-coins-offline');
  for(const width of [380,320]){
    await browser.viewport(width,580);
    for(const view of ['home','channels','history','settings']){await click(`.bottom-nav [data-screen=${view}]`);await layout(`${view}/${width}`);}
  }
  await browser.viewport(380,580);
  await click('.bottom-nav [data-screen=settings]');await screenshot('05-coins-settings');
  await click('[data-action=reset-confirm]');await click('[data-modal=reset]');
  await eventually('!!document.querySelector("[data-action=login]")');
  await layout('reset-welcome/380');
  await verifyViewingStates();
  await browser.viewport(380, 580);
  check(browser.errors.length===0,'No JavaScript exceptions in coin viewing preview');

  const version = await (await fetch(`${debug}/json/version`)).json();
  const control = await protocol(version.webSocketDebuggerUrl);
  try {
    const installed = await control.send('Extensions.loadUnpacked', { path: root, enableInIncognito: false });
    report.extension = { id: installed.id, loaded: true, browser: version.Browser };
    check(!!installed.id, 'Manifest V3 extension loaded in isolated Chrome profile');
    const demoPopup = `chrome-extension://${installed.id}/popup.html?mode=demo`;
    await browser.navigate(demoPopup);
    await eventually('!!document.querySelector(".watch-balance,.welcome,.onboarding")');
    if (await js('!!document.querySelector(".watch-balance")')) {
      await resetDemo();
    } else if (await js('!!document.querySelector(".onboarding")')) await click('[data-action=reset-login]');
    await eventually('!!document.querySelector("[data-action=login]")');
    check(await js('typeof chrome.storage.local.get === "function" && !document.documentElement.dataset.preview'), 'Actual extension origin and chrome.storage are active');
    await click('[data-action=login]'); await click('[data-action=join]'); await click('[data-action=verify]');
    await eventually('!!document.querySelector(".watch-balance")');
    await eventually('!!document.querySelector(".is-running")');
    await screenshot('10-extension-home'); await layout('extension/380');
    await browser.navigate(demoPopup);
    await eventually('!!document.querySelector(".is-running")');
    const stored = await js(`chrome.storage.local.get(${JSON.stringify(key)}).then(v=>v[${JSON.stringify(key)}])`);
    check(stored.auth === 'ready' && stored.running, 'Actual extension storage preserves account and session across popup document reload');
    await click('.bottom-nav [data-screen=history]');
    check(await js('document.querySelectorAll(".session-entry time").length >= 1'),'History survives closing and reopening the popup');
    const tab = await control.send('Target.createTarget', { url: preview });
    try {
      await js('chrome.action.setPopup({ popup: "popup.html?mode=demo" })');
      const window = await control.send('Browser.getWindowForTarget', { targetId: tab.targetId });
      await control.send('Browser.setWindowBounds', { windowId: window.windowId, bounds: { width: 1280, height: 1000 } });
      const allTargets = await control.send('Target.getTargets', { filter: [{}] });
      const tabTarget = allTargets.targetInfos.find(t => t.type === 'tab' && t.url.startsWith(preview));
      await control.send('Extensions.triggerAction', { id: installed.id, targetId: tabTarget?.targetId ?? tab.targetId });
      let popup;
      const deadline = Date.now() + 5000;
      do {
        const targets = await control.send('Target.getTargets', { filter: [{}] });
        popup = targets.targetInfos.find(t => t.type !== 'tab' && t.url === demoPopup && t.targetId !== browser.id);
        if (popup) break;
        await new Promise(resolve => setTimeout(resolve, 80));
      } while (Date.now() < deadline);
      check(!!popup, 'Toolbar action creates the actual popup target');
      const actualPopup = await connect(popup.targetId);
      try {
        let geometry;
        const readyDeadline = Date.now() + 5000;
        do {
          geometry = await actualPopup.evaluate(`(() => {
            const app = document.querySelector('#app');
            return { width: innerWidth, height: innerHeight, ready: !!document.querySelector('.watch-balance'),
              expectedHeight: parseFloat(getComputedStyle(app).getPropertyValue('--popup-height')),
              appHeight: app.getBoundingClientRect().height, navBottom: document.querySelector('.bottom-nav')?.getBoundingClientRect().bottom };
          })()`);
          if (geometry.ready && geometry.width === 380 && geometry.height === geometry.expectedHeight && Math.abs(geometry.appHeight - geometry.height) <= 1 && geometry.navBottom <= geometry.height) break;
          await new Promise(resolve => setTimeout(resolve, 80));
        } while (Date.now() < readyDeadline);
        report.extension.popupGeometry = geometry;
        await actualPopup.screenshot(resolve(root, '.qa/11-toolbar-popup.png'));
        check(geometry.width === 380 && geometry.height === geometry.expectedHeight && geometry.ready && geometry.navBottom <= geometry.height && geometry.appHeight <= geometry.height, 'Native toolbar popup uses the compact shared height with visible navigation');
        check(await actualPopup.evaluate('Math.abs(document.querySelector(".bottom-nav").getBoundingClientRect().top - document.querySelector(".app-content").getBoundingClientRect().bottom) <= 1'), 'Bottom navigation sits directly after the content region');
        check(await actualPopup.evaluate('innerHeight - document.querySelector(".bottom-nav").getBoundingClientRect().bottom <= 1'), 'No blank strip below the bottom navigation');
        check(await actualPopup.evaluate('document.querySelectorAll(".bottom-nav [data-screen]").length === 4 && !document.querySelector(".bottom-nav [data-action]")'), 'The native navigation contains only screen tabs');
        check(await actualPopup.evaluate('document.querySelector(".watch-delta").getBoundingClientRect().bottom <= document.querySelector(".watch-balance").getBoundingClientRect().bottom - 4'),'Compact native balance card keeps its daily earnings visible');
        check(await actualPopup.evaluate('[...document.querySelectorAll(".viewing-status .conditions > .condition")].filter(check => check.getClientRects().length > 0).length === 3'),'All viewing checks stay visible in the native popup');
        check(await actualPopup.evaluate('document.querySelector(".screen-home").scrollHeight <= document.querySelector(".screen-home").clientHeight + 1'),'The native home screen fits without outer scrolling');
        check(await actualPopup.evaluate(`(() => {
          const gap = document.querySelector('.bottom-nav').getBoundingClientRect().top - document.querySelector('.telegram-card').getBoundingClientRect().bottom;
          return gap >= 0 && gap <= 12;
        })()`), 'Only a small inset separates the spend card from navigation');
        const tabHeights = [];
        for (const view of ['channels', 'history', 'settings', 'home']) {
          await actualPopup.evaluate(`document.querySelector('.bottom-nav [data-screen=${view}]').click()`);
          const current = await actualPopup.evaluate(`(() => {
            const main = document.querySelector('.app-content');
            const first = main.querySelector('.channel-search-row') ?? main.firstElementChild;
            const app = document.querySelector('#app');
            return { height: innerHeight, app: app.getBoundingClientRect().height,
              nav: document.querySelector('.bottom-nav').getBoundingClientRect().bottom,
              topInset: first.getBoundingClientRect().top - document.querySelector('.app-header').getBoundingClientRect().bottom,
              expectedInset: parseFloat(getComputedStyle(app).getPropertyValue('--screen-top-inset')) };
          })()`);
          tabHeights.push({ view, ...current });
          check(Math.abs(current.height - geometry.height) <= 1 && Math.abs(current.nav - current.height) <= 1 && Math.abs(current.app - current.height) <= 1, `Shared popup height and no bottom gap: ${view}`);
          check(Math.abs(current.topInset - current.expectedInset) <= 1, `Shared native top inset: ${view}`);
          await actualPopup.screenshot(resolve(root, `.qa/native-${view}.png`));
        }
        report.extension.tabHeights = tabHeights;
        report.screenshots.push('11-toolbar-popup.png');
        report.extension.toolbarAction = 'tested';
        report.extension.popupGeometry = geometry;
      } finally { await actualPopup.close(); }
    } finally {
      await control.send('Target.closeTarget', { targetId: tab.targetId });
      await js('chrome.action.setPopup({ popup: "popup.html" })');
    }
  } catch (error) {
    report.extension.error = error.message;
    if (process.env.MONEY_DROPS_REQUIRE_EXTENSION !== '0') throw error;
  } finally { control.close(); }
  report.success = true;
} finally {
  report.javascriptErrors = browser.errors;
  await writeFile(resolve(root, '.qa/report.json'), JSON.stringify(report, null, 2) + '\n');
  await browser.close();
}
console.log(JSON.stringify({ success: report.success, checks: report.checks.length, extension: report.extension, screenshots: report.screenshots.length }, null, 2));
