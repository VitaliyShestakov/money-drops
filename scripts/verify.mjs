import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './cdp.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const debug = process.env.MONEY_DROPS_DEBUG_URL || 'http://127.0.0.1:9237';
const preview = process.env.MONEY_DROPS_URL || 'http://127.0.0.1:8012';
const key = 'money-drops-demo-v1';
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
async function screenshot(name) {
  await js('document.fonts.ready');
  await js('document.querySelector("#notifications").classList.remove("visible")');
  await browser.screenshot(resolve(root, `.qa/${name}.png`));
  report.screenshots.push(`${name}.png`);
}
async function layout(label) {
  const metrics = await js(`(() => {
    const app = document.querySelector('#app'), main = document.querySelector('main');
    return { width: innerWidth, appWidth: app.getBoundingClientRect().width, horizontal: app.scrollWidth > app.clientWidth,
      mainHeight: main?.clientHeight, mainContentHeight: main?.scrollHeight,
      clipped: [...document.querySelectorAll('button,strong,h1,h2,input,select')].filter(e => e.getClientRects().length && e.scrollWidth > e.clientWidth + 2).map(e => ({text:e.textContent.slice(0,60), width:e.clientWidth, scroll:e.scrollWidth})),
      loadedFonts: document.fonts.check('12px Onest') };
  })()`);
  report.layouts.push({ label, ...metrics });
  check(!metrics.horizontal && metrics.clipped.length === 0, `No horizontal overflow or clipped controls: ${label}`);
  check(metrics.loadedFonts, `Local fonts loaded: ${label}`);
  if (label.startsWith('home/') || label === 'extension/380') check(metrics.mainContentHeight <= metrics.mainHeight + 1, `Main screen fits popup without scrolling: ${label}`);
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
  await eventually('!!document.querySelector(".welcome,.onboarding,.balance-card")');
  // Rasterize the repo-native SVG using Chrome, so the packaged icons need no external dependencies.
  const icons = await js(`(async () => {
    const img = new Image(); img.src = 'assets/icon.svg'; await img.decode();
    return [16,32,48,128].map(size => { const c = document.createElement('canvas'); c.width = c.height = size; c.getContext('2d').drawImage(img,0,0,size,size); return { size, data: c.toDataURL('image/png').split(',')[1] }; });
  })()`);
  for (const entry of icons) await writeFile(resolve(root, `assets/icon-${entry.size}.png`), Buffer.from(entry.data, 'base64'));
  check(icons.length === 4, 'Chrome rasterized four extension icons');
  if (await js('!!document.querySelector(".balance-card")')) {
    await click('[data-screen=settings]'); await click('[data-action=reset-confirm]'); await click('[data-modal=reset]');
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
  await eventually('!!document.querySelector(".balance-card")');
  await screenshot('02-home'); await layout('home/380');
  const contrast = await js(`(() => {
    const button=document.querySelector('.session-button'), s=getComputedStyle(button);
    const rgb=t=>t.match(/[\\d.]+/g).slice(0,3).map(Number).map(x=>x/255);
    const lum=v=>v.map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((a,c,i)=>a+c*[.2126,.7152,.0722][i],0);
    const fg=lum(rgb(s.color));
    return Math.min(...[...s.backgroundImage.matchAll(/rgba?\\([^)]+\\)/g)].map(m=>{const bg=lum(rgb(m[0]));return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)}));
  })()`);
  check(contrast >= 4.5, 'Primary action text contrast is at least 4.5:1');
  await click('[data-action=start]');
  await eventually('!!document.querySelector(".is-running")');
  check(await js('document.querySelector(".status-title").textContent === "Всё ок" && document.querySelector(".app-content").firstElementChild.matches(".viewing-status")'), 'Healthy viewing status is clearly shown above the balance');
  check(await js('getComputedStyle(document.querySelector(".equalizer i")).animationName === "none"'), 'Reduced-motion preference disables session animation');
  check(await js('[...document.querySelectorAll(".counter-track")].every(track=>track.getAnimations().length===0)'), 'Reduced-motion preference disables digit rolling');
  await browser.media('dark', 'no-preference');
  await eventually('[...document.querySelectorAll(".counter-track")].some(track=>track.getAnimations().some(animation=>animation.playState==="running"))');
  check(true, 'Live counter uses smooth per-digit transitions');
  await eventually('Number(document.querySelector(".session-number").dataset.value.replace(",",".")) >= 0.00002');
  check(await js('/^\\d+,\\d{6}$/.test(document.querySelector(".session-number").dataset.value)'), 'Session counter exposes six decimal places and grows before the first kopeck');
  await browser.media('dark');
  await screenshot('03-running');
  await browser.navigate(preview);
  await eventually('!!document.querySelector(".is-running")');
  check(true, 'Running demo session and login survive reload');
  await click('[data-screen=settings]');
  await js('document.querySelector("#scenario").value="muted";document.querySelector("#scenario").dispatchEvent(new Event("change",{bubbles:true}))');
  await click('[data-screen=home]');
  check(await js('document.querySelector(".session-button").disabled && document.querySelector(".session-caption").textContent.includes("звук")'), 'Muted scenario stops and disables accrual');
  check(await js('document.querySelector(".status-title").textContent === "Пауза" && document.querySelector(".status-reason").textContent === "Выключен звук" && document.querySelector(".conditions span:nth-child(3)").textContent.includes("Звук выключен")'), 'Muted playback shows a prominent pause reason and truthful sound label');
  const frozenCounter = await js('document.querySelector(".session-number").dataset.value');
  await js('new Promise(resolve => setTimeout(resolve, 1150))');
  check(await js(`document.querySelector('.session-number').dataset.value === ${JSON.stringify(frozenCounter)}`), 'Sub-kopeck counter stays frozen while playback is blocked');
  await screenshot('04-paused');
  await click('[data-screen=settings]');
  await js('document.querySelector("#scenario").value="youtube";document.querySelector("#scenario").dispatchEvent(new Event("change",{bubbles:true}))');
  await click('[data-screen=home]');
  check(await js('!!document.querySelector("[data-action=start]")'), 'Free tier needs manual restart');
  await click('[data-screen=premium]');
  await screenshot('05-subscription'); await layout('subscription/380');
  check(await js('document.querySelector("[data-tier=boost]").textContent.includes("299")'), 'Boost plan is displayed at 299 rubles');
  await click('[data-action=subscribe][data-plan=auto]');
  await click('[data-modal=subscribe]');
  await eventually('!document.querySelector("#modal").open');
  await click('[data-screen=home]');
  check(await js('!!document.querySelector(".is-running")'), 'Demo subscription starts playback session automatically');
  await click('[data-screen=settings]');
  await screenshot('06-settings'); await layout('settings/380');
  await click('[data-action=toggle-auto]');
  check(await js('document.querySelector("[role=switch]").getAttribute("aria-checked")==="false"'), 'Autostart switch disables automatic sessions');
  await click('[data-screen=home]'); await click('[data-screen=premium]');
  await click('[data-action=subscribe][data-plan=boost]');
  check(await js('document.querySelector("#modal").textContent.includes("299") && document.querySelector("#modal").textContent.includes("0,06")'), 'Boost confirmation shows price and increased rate');
  await click('[data-modal=subscribe]');
  await eventually('!document.querySelector("#modal").open');
  await screenshot('12-boost-subscription'); await layout('boost-subscription/380');
  await click('[data-screen=home]');
  check(await js('document.querySelector(".current-rate").textContent.includes("0,06") && document.querySelector(".rate-multiplier").textContent === "×2" && !!document.querySelector(".is-running")'), 'Boost enables automatic sessions at double rate');
  await screenshot('13-boost-home'); await layout('home/380');
  await browser.navigate(preview);
  await eventually('!!document.querySelector(".rate-multiplier")');
  check(await js('document.querySelector(".current-rate").textContent.includes("0,06")'), 'Boost plan and increased rate survive reload');
  await click('[data-action=stop]');
  await click('[data-screen=wallet]');
  await screenshot('07-wallet'); await layout('wallet/380');
  await click('[data-action=withdraw]');
  check(await js('document.querySelector("#wallet-number").getAttribute("aria-invalid")==="true"'), 'Invalid payout recipient has accessible inline error');
  await js('document.querySelector("#wallet-number").value="4100 1234 5678 90"');
  await click('[data-action=withdraw]');
  await click('[data-modal=withdraw]');
  await eventually('!document.querySelector("#modal").open');
  check(await js('document.querySelector(".balance-value").textContent==="0,00" && document.querySelector("[data-action=withdraw]").disabled'), 'Demo withdrawal reserves balance and prevents repeat payout');
  await screenshot('08-withdrawal'); await layout('withdrawal/380');
  await click('[data-screen=history]');
  check(await js('document.querySelector(".history-row").textContent.includes("Заявка на вывод")'), 'Demo payout appears in transaction history');
  await screenshot('09-history'); await layout('history/380');
  await click('[data-screen=channels]');
  check(await js('!!document.querySelector(".screen-channels .empty-state")'), 'Demo bonus channels have an explicit empty state');
  await layout('channels/380');
  await browser.viewport(320, 580);
  for (const view of ['home', 'channels', 'wallet', 'history', 'settings']) {
    await click(`[data-screen=${view}]`); await layout(`${view}/320`);
  }
  await click('[data-screen=home]'); await click('[data-screen=premium]'); await layout('subscription/320');
  await browser.viewport(380, 580);
  await click('[data-screen=settings]'); await click('[data-action=reset-confirm]'); await click('[data-modal=reset]');
  await eventually('!!document.querySelector("[data-action=login]")');
  check(true, 'Reset returns to fresh guest state');
  await layout('reset-welcome/380');
  check(browser.errors.length === 0, 'No JavaScript exceptions in browser preview');

  const version = await (await fetch(`${debug}/json/version`)).json();
  const control = await protocol(version.webSocketDebuggerUrl);
  try {
    const installed = await control.send('Extensions.loadUnpacked', { path: root, enableInIncognito: false });
    report.extension = { id: installed.id, loaded: true, browser: version.Browser };
    check(!!installed.id, 'Manifest V3 extension loaded in isolated Chrome profile');
    await browser.navigate(`chrome-extension://${installed.id}/popup.html?mode=demo`);
    await js('chrome.storage.local.set({"money-drops-environment":"demo"})');
    await eventually('!!document.querySelector(".balance-card,.welcome,.onboarding")');
    if (await js('!!document.querySelector(".balance-card")')) {
      await click('[data-screen=settings]'); await click('[data-action=reset-confirm]'); await click('[data-modal=reset]');
    } else if (await js('!!document.querySelector(".onboarding")')) await click('[data-action=reset-login]');
    await eventually('!!document.querySelector("[data-action=login]")');
    check(await js('typeof chrome.storage.local.get === "function" && !document.documentElement.dataset.preview'), 'Actual extension origin and chrome.storage are active');
    await click('[data-action=login]'); await click('[data-action=join]'); await click('[data-action=verify]');
    await eventually('!!document.querySelector(".balance-card")');
    await click('[data-action=start]');
    await eventually('!!document.querySelector(".is-running")');
    await screenshot('10-extension-home'); await layout('extension/380');
    await browser.navigate(`chrome-extension://${installed.id}/popup.html?mode=demo`);
    await eventually('!!document.querySelector(".is-running")');
    const stored = await js(`chrome.storage.local.get(${JSON.stringify(key)}).then(v=>v[${JSON.stringify(key)}])`);
    check(stored.auth === 'ready' && stored.running, 'Actual extension storage preserves account and session across popup document reload');
    const tab = await control.send('Target.createTarget', { url: preview });
    try {
      const window = await control.send('Browser.getWindowForTarget', { targetId: tab.targetId });
      await control.send('Browser.setWindowBounds', { windowId: window.windowId, bounds: { width: 1280, height: 1000 } });
      const allTargets = await control.send('Target.getTargets', { filter: [{}] });
      const tabTarget = allTargets.targetInfos.find(t => t.type === 'tab' && t.url.startsWith(preview));
      await control.send('Extensions.triggerAction', { id: installed.id, targetId: tabTarget?.targetId ?? tab.targetId });
      let popup;
      const deadline = Date.now() + 5000;
      do {
        const targets = await control.send('Target.getTargets', { filter: [{}] });
        popup = targets.targetInfos.find(t => t.type !== 'tab' && t.url === `chrome-extension://${installed.id}/popup.html` && t.targetId !== browser.id);
        if (popup) break;
        await new Promise(resolve => setTimeout(resolve, 80));
      } while (Date.now() < deadline);
      check(!!popup, 'Toolbar action creates the actual popup target');
      const actualPopup = await connect(popup.targetId);
      try {
        let geometry;
        const readyDeadline = Date.now() + 5000;
        do {
          geometry = await actualPopup.evaluate('({width:innerWidth,height:innerHeight,ready:!!document.querySelector(".balance-card"),appHeight:document.querySelector("#app").getBoundingClientRect().height,navBottom:document.querySelector(".bottom-nav")?.getBoundingClientRect().bottom})');
          if (geometry.ready && geometry.width === 380 && geometry.height === 580) break;
          await new Promise(resolve => setTimeout(resolve, 80));
        } while (Date.now() < readyDeadline);
        report.extension.popupGeometry = geometry;
        await actualPopup.screenshot(resolve(root, '.qa/11-toolbar-popup.png'));
        check(geometry.width === 380 && geometry.height <= 580 && geometry.height >= 400 && geometry.ready && geometry.navBottom <= geometry.height && geometry.appHeight <= geometry.height, 'Native toolbar popup has correct width and fits available height with visible navigation');
        report.screenshots.push('11-toolbar-popup.png');
        report.extension.toolbarAction = 'tested';
        report.extension.popupGeometry = geometry;
      } finally { await actualPopup.close(); }
    } finally { await control.send('Target.closeTarget', { targetId: tab.targetId }); }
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
