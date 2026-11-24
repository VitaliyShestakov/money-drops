import assert from 'node:assert/strict';
import { readFile,writeFile,mkdir,mkdtemp,cp,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { database } from '../src/db.js';
import { CoinsService } from '../src/coins.js';
import { createApi } from '../src/http.js';
import { configFromEnv } from '../src/config.js';
import { connect } from '../../scripts/cdp.mjs';
const root=fileURLToPath(new URL('../../',import.meta.url));
const production=process.argv.includes('--production'), fixtureEnvironment=production?'production':'development', label=production?'Prod':'Dev', reportPrefix=production?'prod':'dev';
const popupMode=production?'demo':'dev';
const owner=new pg.Pool({connectionString:process.env.DATABASE_URL});
const schema='md_browser_'+randomUUID().replaceAll('-','');
await owner.query(`CREATE SCHEMA ${schema}`);
const dbUrl=new URL(process.env.DATABASE_URL);dbUrl.searchParams.set('options','-c search_path='+schema);
const db=database(dbUrl.toString());await db.init(fixtureEnvironment);
const config=production ? configFromEnv({APP_ENV:'production',API_PUBLIC_URL:'https://api.money-drops.example',DATABASE_URL:dbUrl.toString(),ADMIN_TOKEN:'production-browser-fixture-only-admin-key',TELEGRAM_BOT_USERNAME:'money_drops_bot',TELEGRAM_BOT_TOKEN:'fixture-only-never-used',TELEGRAM_CHANNEL_ID:'@money_drops_app',TELEGRAM_CHANNEL_URL:'https://t.me/money_drops_app',ALLOWED_ORIGINS:'chrome-extension://'+'a'.repeat(32)}) : {...configFromEnv({}),adminToken:'browser-fixture-only-admin-key-32-characters',devAuth:true};
const service=new CoinsService(db,config),server=createApi(service,{status:'ready'});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const api='http://127.0.0.1:'+server.address().port;
const report={checks:[],screenshots:[]};
const check=(condition,label)=>{assert.ok(condition,label);report.checks.push(label);};
const fixtureRoot=await mkdtemp(join(tmpdir(),'money-drops-e2e-extension-'));
let control,page,popup,ticker,worker,backgroundPage,idlePage,admin,miniPage;
async function protocol(url){
  const socket=new WebSocket(url);await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});let id=0;const pending=new Map();
  socket.onmessage=({data})=>{const m=JSON.parse(data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(new Error(JSON.stringify(m.error))):p.resolve(m.result);};
  return {send(method,params={}){return new Promise((resolve,reject)=>{const n=++id,timer=setTimeout(()=>{pending.delete(n);reject(new Error('CDP timeout: '+method));},10000);pending.set(n,{resolve,reject,timer});socket.send(JSON.stringify({id:n,method,params}));});},close(){socket.close();}};
}
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=20000){const end=Date.now()+timeout;do{if(await fn())return;await wait(250);}while(Date.now()<end);throw new Error('Timed out: '+label);}
try{
  for(const name of ['manifest.json','popup.html','styles.css','app.js','model.js','background.js','toolbar.js','content.js','client.js','assets'])await cp(join(root,name),join(fixtureRoot,name),{recursive:true});
  const trackerPath=join(fixtureRoot,'content.js');
  const tracker=await readFile(trackerPath,'utf8');
  const pushSample='async function send(){';
  assert.ok(tracker.includes(pushSample));
  await writeFile(trackerPath,tracker.replace(pushSample,pushSample+'if(document.documentElement.hasAttribute("data-withhold-playback-pushes"))return;'));
  await writeFile(join(fixtureRoot,'runtime-config.js'),`export const API_URL = ${JSON.stringify(api)};\nexport const BUILD_ENV = ${JSON.stringify(fixtureEnvironment)};\n`);
  const version=await(await fetch((process.env.MONEY_DROPS_DEBUG_URL||'http://127.0.0.1:9237')+'/json/version')).json();control=await protocol(version.webSocketDebuggerUrl);
  const installed=await control.send('Extensions.loadUnpacked',{path:fixtureRoot});
  if(production)config.allowedOrigins.push('chrome-extension://'+installed.id);
  // Private fixture data: this never enables the dev-login HTTP route in production.
  const auth=await service.devLogin(randomUUID(),'900001234');
  const headers={Authorization:'Bearer '+auth.token,'Content-Type':'application/json'};
  const snapshot=async()=>{const r=await fetch(api+'/v1/me',{headers});assert.ok(r.ok);return r.json();};
  ticker=setInterval(()=>db.transaction(c=>service.settle(c)).catch(()=>{}),1000);
  popup=await connect();await popup.viewport(380,580);await popup.media('dark');
  await popup.navigate(`chrome-extension://${installed.id}/popup.html?mode=${popupMode}`);
  await until(()=>popup.evaluate('!!document.querySelector(".welcome")'),'guest popup ready');
  const authKey=production?'money-drops-production-auth':'money-drops-dev-auth';
  await popup.evaluate(`chrome.storage.local.set({'money-drops-environment':${JSON.stringify(production?'demo':'development')},${JSON.stringify(authKey)}:${JSON.stringify(auth.token)}})`);
  await popup.navigate(`chrome-extension://${installed.id}/popup.html?mode=${popupMode}`);
  await until(()=>popup.evaluate('!!document.querySelector(".watch-balance")'),'authenticated dev popup');
  check(await popup.evaluate('document.querySelector(".balance-value").textContent === "0,00"'),label+' popup starts with server balance, never the local demo gift');
  check(await popup.evaluate('!document.querySelector("[data-action=environment]")'),label+' has no environment switch');
  if(production){
    check(await popup.evaluate('document.querySelector(".demo-label")?.textContent === "Prod"'),'Prod ignores demo URL/storage and keeps its build label');
    check(await popup.evaluate('!document.querySelector("#environment, #scenario, [data-action=dev-admin]")'),'Prod popup contains no dev tools or demo scenarios');
    await popup.evaluate('document.querySelector("[data-screen=home]").click()');
  }
  await popup.evaluate('document.querySelector("[data-screen=channels]").click()');
  await until(()=>popup.evaluate('document.querySelector(".empty-state")?.textContent.includes("Скоро")'),'empty bonus channel list');
  check(true,'Unconfigured bonus channel list has a clear empty state');
  if(production){
    const savedChannel=await fetch(api+'/v1/admin/channel',{method:'POST',headers:{Authorization:'Bearer '+config.adminToken,'Content-Type':'application/json'},body:JSON.stringify({channel:'money_drops_test',displayName:'Bonus <test>',multiplier:1.5,enabled:true})});assert.ok(savedChannel.ok);
  }else{
    admin=await connect();await admin.viewport(900,800);await admin.navigate(api+'/admin');
    await admin.evaluate(`document.querySelector('#key').value=${JSON.stringify(config.adminToken)};document.querySelector('#login button').click()`);
    await until(()=>admin.evaluate('!document.querySelector("#dashboard").hidden'),'admin dashboard');
    await admin.evaluate('document.querySelector("#channel-name").value="https://www.twitch.tv/Money_Drops_Test";document.querySelector("#channel-display").value="Bonus <test>";document.querySelector("#channel-multiplier").value="1.5";document.querySelector("#channel-form button").click()');
    await until(()=>admin.evaluate('!!document.querySelector("#channels article")'),'channel saved through admin form');
    check(await admin.evaluate('document.querySelector("#channels article div").textContent.includes("Bonus <test>") && !document.querySelector("#channels test")'),'Admin channel form saves canonical identities and renders names safely');
    await admin.evaluate('document.querySelector("#channels article button:last-child").click()');
    await until(async()=>!(await(await fetch(api+'/v1/channels')).json()).channels.length,'admin disables bonus channel');
    await until(()=>admin.evaluate('document.querySelector("#channels article button:last-child").textContent === "Включить"'),'disabled row refreshed');
    await admin.evaluate('document.querySelector("#channels article button:last-child").click()');
    await until(async()=>(await(await fetch(api+'/v1/channels')).json()).channels.length===1,'admin re-enables bonus channel');
    await admin.evaluate('document.querySelector("#channels article button").click()');
    check(await admin.evaluate('document.querySelector("#channel-name").value === "money_drops_test" && document.querySelector("#channel-multiplier").value === "1.5"'),'Admin can disable, re-enable and select a saved channel for editing');
    await admin.close();admin=null;
  }
  if(production){
    await service.configureFund({published:true});
    // Private database fixture only: the production grant API stays disabled.
    await db.query('INSERT INTO coin_accounts(user_id,balance_micro) VALUES($1,1000000000)',[auth.userId]);
  }else{
    admin=await connect();await admin.viewport(1000,850);await admin.navigate(api+'/admin');
    await admin.evaluate(`document.querySelector('#key').value=${JSON.stringify(config.adminToken)};document.querySelector('#login button').click()`);
    await until(()=>admin.evaluate('!document.querySelector("#dashboard").hidden'),'coin admin ready');
    await admin.evaluate('document.querySelector("#fund-form button").click()');
    await until(async()=>(await db.query('SELECT id FROM case_slots')).rowCount===50,'fund created via admin form');
    await until(()=>admin.evaluate('[...document.querySelectorAll("#users button")].some(b=>b.textContent.includes("1000"))'),'coin grant control');
    await admin.evaluate('[...document.querySelectorAll("#users button")].find(b=>b.textContent.includes("1000")).click()');
    await until(async()=>(await snapshot()).balanceMicro===1000000000,'coins granted via admin form');
    check(await admin.evaluate('[...document.querySelectorAll("#users button")].some(b=>b.textContent === "Открыть Mini App")'),'Admin UI creates the fund, grants test coins and offers a local Mini App preview');
    await admin.close();admin=null;
  }
  if(production)config.allowedOrigins.push(api);
  miniPage=await connect();await miniPage.viewport(390,844);await miniPage.media('dark');
  miniPage.on('Fetch.requestPaused',async event=>{try{await miniPage.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'application/javascript'}],body:Buffer.from('window.Telegram={WebApp:{initData:"",ready(){},expand(){}}}').toString('base64')});}catch{}});
  await miniPage.send('Fetch.enable',{patterns:[{urlPattern:'https://telegram.org/*',requestStage:'Request'}]});
  if(production){
    const miniLogin=await db.transaction(c=>service.issueMini(c,auth.userId));
    await miniPage.navigate(api+'/miniapp/');await miniPage.evaluate(`sessionStorage.setItem('money-drops-miniapp-production',${JSON.stringify(miniLogin.token)})`);await miniPage.navigate(api+'/miniapp/');
  }else{
    const preview=await service.createPreview(auth.userId);await miniPage.navigate(api+'/miniapp/#preview='+preview.code);
  }
  await until(()=>miniPage.evaluate('!!document.querySelector(".case-card")'),'Mini App authenticated');
  check(await miniPage.evaluate('!location.hash && document.querySelectorAll(".drop-card").length===3'),'Mini App consumes preview URLs and displays the remaining case groups');
  await mkdir(join(root,'.qa'),{recursive:true});await miniPage.screenshot(join(root,'.qa',reportPrefix+'-miniapp-case.png'));report.screenshots.push(reportPrefix+'-miniapp-case.png');
  for(const width of [320,390]){await miniPage.viewport(width,844);check(await miniPage.evaluate('document.documentElement.scrollWidth<=innerWidth'),'Mini App case fits width '+width);}
  await miniPage.evaluate('globalThis.fixtureFetch=fetch;globalThis.fixtureLost=false;globalThis.fetch=async(...args)=>{const response=await fixtureFetch(...args);if(String(args[0]).endsWith("/v1/miniapp/open")&&!fixtureLost){fixtureLost=true;await response.clone().json();throw new TypeError("Isolated lost opening response");}return response;};');
  await miniPage.evaluate('document.querySelector("[data-action=open]").click()');
  await until(()=>miniPage.evaluate('!!document.querySelector("[data-action=retry]")'),'lost opening response offers retry');
  check((await db.query('SELECT id FROM case_openings WHERE user_id=$1',[auth.userId])).rowCount===1,'A lost network response keeps the first server outcome without a second charge');
  await miniPage.evaluate('document.querySelector("[data-action=retry]").click()');
  await until(()=>miniPage.evaluate('!!document.querySelector(".result")'),'server-decided case result');
  check((await db.query('SELECT id FROM case_openings WHERE user_id=$1',[auth.userId])).rowCount===1,'Mini App case animation reveals exactly one server-persisted item');
  await miniPage.evaluate('globalThis.fetch=fixtureFetch;');
  await miniPage.screenshot(join(root,'.qa',reportPrefix+'-miniapp-result.png'));report.screenshots.push(reportPrefix+'-miniapp-result.png');
  await miniPage.evaluate('document.querySelector("[data-modal=inventory]").click()');
  await until(()=>miniPage.evaluate('!!document.querySelector(".inventory-card")'),'won item in inventory');
  await miniPage.screenshot(join(root,'.qa',reportPrefix+'-miniapp-inventory.png'));report.screenshots.push(reportPrefix+'-miniapp-inventory.png');
  await miniPage.evaluate('document.querySelector("[data-action=exchange-confirm]").click();document.querySelector("[data-modal=exchange]").click()');
  await until(()=>miniPage.evaluate('!!document.querySelector(".screen-inventory .empty")'),'exchange removes owned item');
  await miniPage.evaluate('document.querySelector("[data-screen=case]").click()');
  check(await miniPage.evaluate('document.querySelector(".open-case").disabled && document.querySelector(".case-reason").textContent.includes("уже открыт")'),'Exchanging a skin cannot bypass the weekly opening limit');
  if(!production){
    admin=await connect();await admin.viewport(1000,850);await admin.navigate(api+'/admin');
    admin.on('Page.javascriptDialogOpening',()=>void admin.send('Page.handleJavaScriptDialog',{accept:true}));
    await admin.evaluate(`document.querySelector('#key').value=${JSON.stringify(config.adminToken)};document.querySelector('#login button').click()`);
    await until(()=>admin.evaluate('!!document.querySelector(".reset-case-limit")'),'weekly limit control appears for the account that opened a case');
    await admin.evaluate('setTimeout(()=>document.querySelector(".reset-case-limit").click(),0)');
    await until(()=>admin.evaluate('!document.querySelector(".reset-case-limit") && document.querySelector("#message").textContent.includes("Лимит кейсов сброшен")'),'admin limit reset completes');
    await miniPage.evaluate('document.querySelector("[data-action=refresh]").click()');
    await until(()=>miniPage.evaluate('document.querySelector(".week-strip").textContent.includes("Доступно: 1 открытие")'),'Mini App shows the restored limit');
    check((await db.query('SELECT id FROM case_openings WHERE user_id=$1',[auth.userId])).rowCount===1,'Admin can clear the weekly limit from the UI while preserving the opening');
    await admin.close();admin=null;
  }
  await miniPage.evaluate('document.querySelector("[data-screen=profile]").click();document.querySelector("[data-action=plan]").click()');
  check(await miniPage.evaluate('document.querySelector("#modal").textContent.includes("Оплата ещё не подключена")'),'Mini App subscription controls cannot grant paid plans or charge money');
  check(miniPage.errors.length===0,'Mini App has no JavaScript exceptions during its case and inventory flow');
  await miniPage.close();miniPage=null;
  await popup.send('Page.bringToFront');
  const originalChannels=service.channels.bind(service);let channelFailure='Temporary channel list failure <test>';
  service.channels=async(includeDisabled=false)=>{if(channelFailure&&!includeDisabled)throw Object.assign(new Error(channelFailure),{status:503});return originalChannels(includeDisabled);};
  await popup.evaluate('document.querySelector("[data-action=reload-channels]").click()');
  await until(()=>popup.evaluate('document.querySelector(".screen-channels").textContent.includes("Temporary channel list failure <test>")'),'channel failure explanation');
  check(await popup.evaluate('!document.querySelector(".screen-channels test")'),'Channel request failures are shown as escaped text');
  channelFailure='';
  await until(()=>popup.evaluate('!!document.querySelector(".bonus-channel-card")'),'channel list automatically recovers',8000);
  check(true,'A transient channel-list error automatically recovers without reopening the screen');
  channelFailure='Another temporary channel list failure';
  await popup.evaluate('document.querySelector("[data-action=reload-channels]").click()');
  await until(()=>popup.evaluate('!!document.querySelector(".channel-error")'),'cached list marked stale');
  check(await popup.evaluate('!!document.querySelector(".bonus-channel-card") && document.querySelector(".channel-error").textContent.includes("Another temporary channel list failure")'),'Failed refresh retains the last loaded list and explains the actual error');
  channelFailure='';
  await until(()=>popup.evaluate('!document.querySelector(".channel-error")'),'cached channel list recovers',8000);
  service.channels=originalChannels;

  check(await popup.evaluate('document.querySelector(".bonus-channel-details strong").textContent === "Bonus <test>" && !document.querySelector(".bonus-channel-details test")'),'Bonus channel names render as text');
  check(await popup.evaluate('document.querySelector(".bonus-channel-card").href === "https://www.twitch.tv/money_drops_test" && document.querySelector(".bonus-channel-group .bonus-channel-factor").textContent === "×1,5" && document.querySelector(".bonus-channel-group .bonus-channel-rate").textContent === "150"'),'Channel group shows canonical link, multiplier and current Free rate');
  await popup.evaluate('document.querySelector("[data-screen=home]").click()');
  check(await popup.evaluate('!document.querySelector("[data-action=start], [data-action=stop]")'),'The popup has no manual viewing controls');
  check(!(await snapshot()).armed,'An account cannot start viewing before signing into Twitch');
  await popup.close();popup=null;
  page=await connect();await page.viewport(1200,850);
  const url='https://www.twitch.tv/money_drops_test';
  const html=`<!doctype html><html><head><title>Money Drops playback &lt;test&gt; - Twitch</title></head><body style="background:#17121f;color:white;font:18px system-ui"><h1>Isolated playback fixture</h1><div data-a-target="video-player"><video id="video" width="640" height="360" playsinline></video><span data-a-target="player-live-indicator">LIVE</span></div><canvas id="canvas" width="640" height="360" hidden></canvas><script>const c=document.querySelector('canvas'),ctx=c.getContext('2d'),v=document.querySelector('video');v.srcObject=c.captureStream(20);v.volume=1;v.muted=false;let t=0;setInterval(()=>{ctx.fillStyle='hsl('+t+++',50%,30%)';ctx.fillRect(0,0,640,360);ctx.fillStyle='white';ctx.font='30px sans-serif';ctx.fillText('Money Drops test '+t,40,180)},50);</script></body></html>`;
  page.on('Fetch.requestPaused',async event=>{
    try{await page.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from(html).toString('base64')});}catch{}
  });
  await page.send('Fetch.enable',{patterns:[{urlPattern:'https://www.twitch.tv/*',requestStage:'Request'}]});
  await page.send('Network.deleteCookies',{name:'auth-token',domain:'.twitch.tv',path:'/'});
  await page.navigate(url);await page.send('Page.bringToFront');
  await page.send('Runtime.evaluate',{expression:'document.querySelector("video").play()',awaitPromise:true,userGesture:true});
  const workerTargets=await(await fetch((process.env.MONEY_DROPS_DEBUG_URL||'http://127.0.0.1:9237')+'/json/list')).json();
  const workerTarget=workerTargets.find(t=>t.type==='service_worker'&&t.url===`chrome-extension://${installed.id}/background.js`);
  worker=await protocol(workerTarget.webSocketDebuggerUrl);
  const badge=async()=>{
    const result=await worker.send('Runtime.evaluate',{
      expression:`chrome.action.getBadgeBackgroundColor({}).then(color=>({'21,128,61':'✔','180,83,9':'II','185,28,28':'!','80,48,121':'✦','124,58,237':'D','100,116,139':'!'}[color.slice(0,3).join(',')]||''))`,
      awaitPromise:true,returnByValue:true
    });
    return result.result.value;
  };

  const guestTargets=await control.send('Target.getTargets',{filter:[{}]});
  const guestTab=guestTargets.targetInfos.find(t=>t.type==='tab'&&t.url===url);
  await control.send('Extensions.triggerAction',{id:installed.id,targetId:guestTab?.targetId??page.id});
  let guestPopup;
  await until(async()=>{const targets=await control.send('Target.getTargets',{filter:[{}]});guestPopup=targets.targetInfos.find(t=>t.type==='page'&&t.url===`chrome-extension://${installed.id}/popup.html`);return !!guestPopup;},'guest popup opens');
  popup=await connect(guestPopup.targetId);
  await until(()=>popup.evaluate('document.querySelector(".status-auth-required .status-title")?.textContent === "Вход в Twitch"'),'Twitch login status');
  check(await popup.evaluate('!!document.querySelector("[data-action=twitch-login]")'),'Guest viewer has a clear Twitch sign-in action');
  await popup.screenshot(join(root,'.qa',reportPrefix+'-twitch-login-required.png'));report.screenshots.push(reportPrefix+'-twitch-login-required.png');
  await popup.close();popup=null;await page.send('Page.bringToFront');
  await until(async()=>await badge()==='!','red guest toolbar badge');
  // Even a session armed directly on the server must reject guest playback signals.
  await service.start(await service.auth(auth.token));
  await until(async()=> (await snapshot()).reason==='twitch_auth_required','server rejects guest playback');
  const guestBalance=(await snapshot()).balanceMicro;await wait(1200);
  check((await snapshot()).balanceMicro===guestBalance && !(await snapshot()).running,'Guest playback cannot earn coins despite a valid app account and active video');
  await service.stop(await service.auth(auth.token));
  // Synthetic cookie stays inside this isolated Chrome profile; no Twitch credentials are used.
  const twitchCookie='fixture-'+randomUUID();
  const originalHeartbeat=service.heartbeat.bind(service);let wireSample;
  service.heartbeat=async(auth,input)=>{wireSample=input.sample;return originalHeartbeat(auth,input);};
  await worker.send('Runtime.evaluate',{expression:`(() => {
    const original=fetch;
    globalThis.originalFetch=original;
    globalThis.fetch=async(url,...options)=>{
      if(String(url).endsWith('/v1/me'))await new Promise(resolve=>setTimeout(resolve,5200));
      return original(url,...options);
    };
  })()`});
  await page.send('Network.setCookie',{name:'auth-token',value:twitchCookie,url,domain:'.twitch.tv',path:'/',secure:true});
  await until(async()=>wireSample?.twitchAuthenticated===true&&(await snapshot()).armed,'automatic start after slow account reads with the popup closed',23000);
  await worker.send('Runtime.evaluate',{expression:'globalThis.fetch=originalFetch;delete globalThis.originalFetch;'});
  check(true,'The background worker confirms the same player again when account reads outlast the original playback sample');
  await until(async()=> (await snapshot()).sessionEarnedMicro>0 && (await snapshot()).running,'real content-script playback heartbeats earn server coins');
  check(true,'Free viewing starts automatically from the content script and earns server coins with the popup closed');
  check(wireSample.twitchAuthenticated===true && !JSON.stringify(wireSample).includes(twitchCookie),'Only the authenticated boolean reaches the backend; the Twitch cookie is never forwarded');
  await page.send('Network.deleteCookies',{name:'auth-token',domain:'.twitch.tv',path:'/'});
  await until(async()=> (await snapshot()).reason==='twitch_auth_required'&&await badge()==='!','logout immediately pauses viewing',5000);
  const loggedOutBalance=(await snapshot()).balanceMicro;await wait(1200);
  check((await snapshot()).balanceMicro===loggedOutBalance,'Logging out of Twitch freezes coins while the stream keeps playing');
  await page.send('Network.setCookie',{name:'auth-token',value:twitchCookie,url,domain:'.twitch.tv',path:'/',secure:true});
  try{await until(async()=> (await snapshot()).running,'login restores viewing proof',10000);}
  catch(error){
    const state=await snapshot();
    const debug=await worker.send('Runtime.evaluate',{expression:'(async()=>({media:await activeSample(),revision:twitchAuthRevision}))()',awaitPromise:true,returnByValue:true});
    console.log(JSON.stringify({reason:state.reason,armed:state.armed,running:state.running,playback:debug.result.value}));
    throw error;
  }
  check((await snapshot()).serverRateMicro===150000000,'Free playback applies the server-owned channel multiplier');
  // Keep the player moving while changing routes exactly as a Twitch SPA navigation does.
  for(const path of ['/money_drops_test/clip/Example','/videos/123456']){
    await page.evaluate('history.pushState(null, "", '+JSON.stringify(path)+')');
    await until(async()=> (await snapshot()).reason==='not_live','server pauses accrual for '+path,5000);
    const blockedBalance=(await snapshot()).balanceMicro;
    await page.evaluate('document.dispatchEvent(new Event("visibilitychange"))');
    await wait(800);
    check((await snapshot()).balanceMicro===blockedBalance,'Playing video never earns on '+path);
  }
  await page.evaluate('history.pushState(null, "", "/money_drops_test");document.dispatchEvent(new Event("visibilitychange"))');
  await until(async()=> (await snapshot()).running,'live earnings resume after returning to the channel',5000);

  // Exercise the toolbar popup while the underlying media tab keeps playing.
  const targets=await control.send('Target.getTargets',{filter:[{}]});
  const mediaTab=targets.targetInfos.find(t=>t.type==='tab'&&t.url===url);
  await until(async()=>await badge()==='✦','enhanced bonus badge with popup closed');
  check(true,'Toolbar badge confirms active accrual while the popup is closed');
  check((await worker.send('Runtime.evaluate',{expression:'chrome.action.getBadgeText({})',awaitPromise:true,returnByValue:true})).result.value==='✦','Chrome native badge overlays the full-size extension icon');
  const bonusColors=await worker.send('Runtime.evaluate',{expression:'Promise.all([chrome.action.getBadgeBackgroundColor({}),chrome.action.getBadgeTextColor({})])',awaitPromise:true,returnByValue:true});
  check(JSON.stringify(bonusColors.result.value)===JSON.stringify([[80,48,121,255],[255,255,255,255]]),'Chrome native badge uses plum background and white text');
  const tooltip=await worker.send('Runtime.evaluate',{expression:'chrome.action.getTitle({})',awaitPromise:true,returnByValue:true});
  check(tooltip.result.value.includes('Баллы активности —'),'Toolbar tooltip includes the server balance');
  check(tooltip.result.value.includes('Бонусный канал ×1,5')&&tooltip.result.value.includes('150 баллов/час'),'Bonus badge tooltip explains the streamer factor and effective rate');
  // A paused supported tab used to overwrite the foreground session's playback proof.
  backgroundPage=await connect();
  backgroundPage.on('Fetch.requestPaused',async event=>{try{await backgroundPage.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:200,responseHeaders:[{name:'Content-Type',value:'text/html'}],body:Buffer.from(html).toString('base64')});}catch{}});
  await backgroundPage.send('Fetch.enable',{patterns:[{urlPattern:'https://www.twitch.tv/*',requestStage:'Request'}]});
  await backgroundPage.navigate('https://www.twitch.tv/paused_background');
  await page.send('Page.bringToFront');
  await until(async()=>(await snapshot()).running&&await badge()==='✦','foreground session restored');
  await backgroundPage.evaluate('globalThis.noisyTab=setInterval(()=>document.dispatchEvent(new Event("pause",{bubbles:true})),100)');
  let interrupted=false;
  const noiseDeadline=Date.now()+2500;
  while(Date.now()<noiseDeadline){if(!(await snapshot()).running)interrupted=true;await wait(100);}
  await backgroundPage.evaluate('clearInterval(noisyTab)');
  check(!interrupted,'Repeated paused-video signals from a background tab never interrupt foreground accrual');
  idlePage=await connect();await idlePage.send('Page.bringToFront');
  await until(async()=>!(await snapshot()).running&&await badge()==='II','pause after switching to an unsupported tab',2000);
  const returnedAt=Date.now();await page.send('Page.bringToFront');
  await until(async()=>(await snapshot()).running&&await badge()==='✦','quick foreground recovery',2000);
  check(Date.now()-returnedAt<2000,'Returning to the media tab restores confirmed live status in under two seconds');
  await idlePage.close();idlePage=null;
  await backgroundPage.close();backgroundPage=null;


  await worker.send('Runtime.evaluate',{expression:'globalThis.originalWindowGet=chrome.windows.get;'});
  await control.send('Extensions.triggerAction',{id:installed.id,targetId:mediaTab?.targetId??page.id});
  let nativeTarget;
  await until(async()=>{const targets=await control.send('Target.getTargets',{filter:[{}]});nativeTarget=targets.targetInfos.find(t=>t.type==='page'&&t.url===`chrome-extension://${installed.id}/popup.html`);return !!nativeTarget;},'native popup opens');
  popup=await connect(nativeTarget.targetId);
  await until(()=>popup.evaluate('!!document.querySelector(".watch-balance")'),'native popup authenticated');
  await until(()=>popup.evaluate('document.querySelector(".viewing-creator").textContent.includes("money_drops_test")'),'current streamer label');
  check(await popup.evaluate('document.querySelector(".viewing-creator").textContent === "Twitch · money_drops_test"'),'Native popup displays the current streamer');
  check(await popup.evaluate('document.querySelector(".app-content").firstElementChild.matches(".viewing-status")'),'Viewing status is the first block above the balance');
  await until(()=>popup.evaluate('document.querySelector(".status-ok .status-title")?.textContent === "Начисления идут"'),'clear healthy status');
  check(true,'Confirmed active playback shows the green accrual status');
  check(await popup.evaluate('document.querySelector(".rate-multiplier").textContent === "×1,5" && document.querySelector(".current-rate-value").textContent === "150,00"'),'Native popup shows the active channel bonus next to its rate');
  check(await popup.evaluate('[".platform-icon",".viewing-creator",".timer",".small-badge"].every(selector=>document.querySelector(".watch-stream "+selector))'),'Channel header contains the platform, streamer, test badge and timer');
  await popup.evaluate('globalThis.originalRequestAnimationFrame=requestAnimationFrame;window.requestAnimationFrame=()=>0;');

  // Windows can mark the owning browser window unfocused while its action popup has focus.
  await worker.send('Runtime.evaluate',{expression:`chrome.windows.get=async(...args)=>({...await originalWindowGet(...args),focused:false});`});
  const popupTotals = target => target.evaluate('[document.querySelector(".balance-value").textContent, document.querySelector(".today-value").textContent]');
  const frozenBefore = await popupTotals(popup);
  const nativeBefore=(await snapshot()).balanceMicro;
  const nativeEarnedBefore=(await snapshot()).sessionEarnedMicro;
  await wait(6500);
  check((await snapshot()).balanceMicro>nativeBefore,'Focused native popup preserves accrual when Chrome reports its owner window unfocused');
  await until(async()=>await popup.evaluate('Number(document.querySelector(".session-number").dataset.value.replace(",","."))')>nativeEarnedBefore/1e6,'counter advances without animation frames');
  check(true,'Confirmed earnings counter advances even when Chrome suspends popup animation frames');
  check(JSON.stringify(await popupTotals(popup))===JSON.stringify(frozenBefore),'Balance and daily total stay put while session earnings grow');
  check(await popup.evaluate('/^\\d+,\\d{2}$/.test(document.querySelector(".session-number").dataset.value)'),'Session counter presents two decimal places while preserving confirmed coin precision');
  const cadence=await popup.evaluate(`new Promise(resolve=>{let previous=Math.round(Number(document.querySelector('.session-number').dataset.value.replace(',','.'))*1e6),changes=0,maxStep=0;const timer=setInterval(()=>{const value=Math.round(Number(document.querySelector('.session-number').dataset.value.replace(',','.'))*1e6);if(value!==previous){changes++;maxStep=Math.max(maxStep,value-previous);previous=value;}},25);setTimeout(()=>{clearInterval(timer);resolve({changes,maxStep});},7000);})`);
  report.counterCadence=cadence;
  check(cadence.changes>=5&&cadence.maxStep<=40_000,'Native popup rolls confirmed batches through small steps: '+JSON.stringify(cadence));

  check(await popup.evaluate('Number(document.querySelector(".session-number").dataset.value.replace(",","."))')<=(await snapshot()).sessionEarnedMicro/1e6,'Displayed counter never exceeds server-confirmed earnings');
  await popup.evaluate('window.requestAnimationFrame=originalRequestAnimationFrame;delete globalThis.originalRequestAnimationFrame;');

  check(await popup.evaluate('document.querySelector(".conditions > .condition:nth-child(2)").classList.contains("condition-ok")'),'Native popup shows the underlying media tab as active');
  await popup.evaluate(`globalThis.counterTrace={last:0,drops:0};globalThis.counterTraceTimer=setInterval(()=>{const value=document.querySelector('.session-number')?.dataset.value;if(!value)return;const amount=Math.round(Number(value.replace(',','.'))*1e6);if(amount<counterTrace.last)counterTrace.drops++;counterTrace.last=amount;},20)`);

  await page.evaluate('document.querySelector("video").pause()');
  await until(async()=>!(await snapshot()).running&&await popup.evaluate('document.querySelector(".status-paused .condition-warning .condition-value")?.textContent === "На паузе"'),'paused native popup');
  const pausedTotals = await snapshot();
  const formatCoins = micro => (Math.floor(micro / 10_000) / 100).toLocaleString('ru-RU', {minimumFractionDigits:2, maximumFractionDigits:2});
  check(JSON.stringify(await popupTotals(popup))===JSON.stringify([formatCoins(pausedTotals.balanceMicro),formatCoins(pausedTotals.todayMicro)]),'Pausing releases the confirmed balance and daily total together');
  await until(async()=>await badge()==='II','paused badge');check(true,'Toolbar badge switches to pause when the video pauses');
  check(await popup.evaluate('!!document.querySelector(".status-paused .status-symbol") && document.querySelector(".status-reason").textContent === "Возобновите воспроизведение"'),'Top status shows the pause and how to resume playback');
  await worker.send('Runtime.evaluate',{expression:'globalThis.originalTabGet=chrome.tabs.get;chrome.tabs.get=async(...args)=>({...await originalTabGet(...args),active:false});'});
  await until(()=>popup.evaluate('document.querySelector(".conditions > .condition:nth-child(2)").classList.contains("condition-warning")'),'inactive condition updates while already paused');
  check(true,'Popup refreshes tab activity even when the session remains paused');
  await worker.send('Runtime.evaluate',{expression:'chrome.tabs.get=originalTabGet;delete globalThis.originalTabGet;'});
  await until(()=>popup.evaluate('document.querySelector(".conditions > .condition:nth-child(2)").classList.contains("condition-ok")'),'active condition recovers while paused');
  check(true,'Popup clears stale inactive indicators without restarting the session');
  await page.send('Runtime.evaluate',{expression:'document.querySelector("video").play()',awaitPromise:true,userGesture:true});
  await until(async()=>(await snapshot()).running&&await popup.evaluate('!!document.querySelector(".is-running")'),'native popup resumes from pause',2000);
  await wait(500);
  const traced=await popup.evaluate('clearInterval(counterTraceTimer);counterTrace');
  check(traced.drops===0,'Visible counter never rolls back across pause and rapid resume while popup stays open');


  await popup.close();popup=null;
  await worker.send('Runtime.evaluate',{expression:'chrome.windows.get=originalWindowGet;delete globalThis.originalWindowGet;'});
  await page.send('Page.bringToFront');
  await page.send('Runtime.evaluate',{expression:'document.querySelector("video").play()',awaitPromise:true,userGesture:true});
  await until(async()=>(await snapshot()).running,'playback resumes after closing native popup');

  await page.evaluate('document.querySelector("video").pause()');
  await until(async()=> !(await snapshot()).running,'pause reported');await wait(1500);
  const paused=(await snapshot()).balanceMicro;await wait(5500);
  check((await snapshot()).balanceMicro===paused,'Paused playback does not accrue server money');
  const plan=await fetch(api+'/v1/admin/plan',{method:'POST',headers:{Authorization:'Bearer '+config.adminToken,'Content-Type':'application/json'},body:JSON.stringify({userId:auth.userId,plan:'boost'})});assert.ok(plan.ok);
  await page.send('Runtime.evaluate',{expression:'document.querySelector("video").play()',awaitPromise:true,userGesture:true});
  await until(async()=> (await snapshot()).balanceMicro>paused,'resumed Boost playback');
  check((await snapshot()).serverRateMicro===300000000,'Server multiplies the channel bonus and Boost rate while keeping the existing balance');
  await page.evaluate('document.querySelector("video").muted=true');
  await until(async()=> !(await snapshot()).running,'muted playback stopped');await wait(1500);
  const muted=(await snapshot()).balanceMicro;await wait(5500);
  check((await snapshot()).balanceMicro===muted,'Muted playback stops server accrual');
  const mutedStatus=await worker.send('Runtime.evaluate',{expression:'chrome.action.getTitle({})',awaitPromise:true,returnByValue:true});
  check(mutedStatus.result.value.includes('Выключен звук'),'Muted status names the actual sound problem');
  await until(async()=>await badge()==='II','muted badge');
  check(true,'Toolbar badge reflects muted playback with the popup closed');
  await worker.send('Runtime.evaluate',{expression:'globalThis.originalFetch=fetch;globalThis.fetch=async()=>{throw new TypeError("Isolated offline fixture");};'});
  await until(async()=>await badge()==='!','offline badge');
  check(true,'Toolbar badge reports unavailable API without keeping a stale green status');
  await worker.send('Runtime.evaluate',{expression:'globalThis.fetch=originalFetch;delete globalThis.originalFetch;'});

  popup=await connect();await popup.viewport(380,580);await popup.media('dark');
  await popup.navigate(`chrome-extension://${installed.id}/popup.html?mode=${popupMode}`);
  await until(()=>popup.evaluate('!!document.querySelector(".rate-multiplier")'),'live Boost popup');
  const connectedRate=(await snapshot()).serverRateMicro/1e6;
  check(await popup.evaluate(`document.querySelector('.current-rate-value').textContent === ${JSON.stringify(connectedRate.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:6}))}`),'Connected popup renders the server-issued rate for its current viewing context');
  check(await popup.evaluate('Math.round(Number(document.querySelector(".session-number").dataset.value.replace(",","."))*1e6)')>=traced.last,'Reopening the popup preserves confirmed session progress');
  await mkdir(join(root,'.qa'),{recursive:true});await popup.screenshot(join(root,'.qa',reportPrefix+'-connected-home.png'));report.screenshots.push(reportPrefix+'-connected-home.png');
  check(await popup.evaluate('!document.querySelector("[data-screen=wallet], [data-screen=premium], [data-action=withdraw]")'),'Extension contains viewing tools without cash, inventory or subscription checkout');
  await popup.evaluate('document.querySelector("[data-screen=channels]").click()');
  await until(()=>popup.evaluate('document.querySelector(".bonus-channel-group .bonus-channel-rate")?.textContent === "300"'),'Boost channel group rate');
  check(true,'Channel list rates include the current paid plan');
  await popup.screenshot(join(root,'.qa',reportPrefix+'-bonus-channels.png'));report.screenshots.push(reportPrefix+'-bonus-channels.png');
  const pausedSession=await snapshot();
  const expiredAt=Date.now()-61_000;
  await db.query('UPDATE watch_sessions SET last_heartbeat=$1,created_at=$1 WHERE id=$2',[expiredAt,pausedSession.sessionId]);
  await until(async()=>!(await snapshot()).armed,'a long pause closes the old session');
  check((await snapshot()).balanceMicro===pausedSession.balanceMicro,'Automatic closure preserves the confirmed balance');
  await page.evaluate('document.documentElement.setAttribute("data-withhold-playback-pushes","")');
  await page.send('Page.bringToFront');
  // Let the focus-triggered checks finish while the video is still muted.
  await wait(750);
  await page.evaluate('document.querySelector("video").muted=false');
  await until(async()=>{
    await popup.evaluate('chrome.runtime.sendMessage({type:"MD_COMMAND",action:"state"})');
    const current=await snapshot();
    return current.sessionId!==pausedSession.sessionId && current.running && current.balanceMicro>pausedSession.balanceMicro;
  },'unmuting starts a new session with periodic playback messages withheld');
  check(true,'Popup polling starts and confirms playback while the content script only responds to sample requests');
  await popup.evaluate('chrome.runtime.sendMessage({type:"MD_COMMAND",action:"logout"})');
  await until(async()=>await badge()==='!','login reminder on logout');
  check(true,'Logout shows the toolbar login reminder');
  if(!production){
    await popup.evaluate('chrome.storage.local.set({"money-drops-environment":"demo"})');
    await until(async()=>await badge()==='D','demo badge');check(true,'Demo is labelled separately from confirmed accrual');
  }

  report.success=true;
}finally{
  clearInterval(ticker);
  if(page)await page.send('Network.deleteCookies',{name:'auth-token',domain:'.twitch.tv',path:'/'}).catch(()=>{});
  if(popup)await popup.close().catch(()=>{});if(page)await page.close().catch(()=>{});if(control)control.close();if(worker)worker.close();if(backgroundPage)await backgroundPage.close().catch(()=>{});if(idlePage)await idlePage.close().catch(()=>{});if(admin)await admin.close().catch(()=>{});if(miniPage)await miniPage.close().catch(()=>{});
  await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});await db.close();await owner.query(`DROP SCHEMA ${schema} CASCADE`);await owner.end();
  await mkdir(join(root,'.qa'),{recursive:true});await writeFile(join(root,'.qa',reportPrefix+'-report.json'),JSON.stringify(report,null,2)+'\n');
  await rm(fixtureRoot,{recursive:true,force:true});
}
console.log(JSON.stringify(report,null,2));
