import { API_URL, BUILD_ENV } from './runtime-config.js';
import { toolbarBadge } from './toolbar.js';
import { freezeAccountTotals } from './model.js';
const API=API_URL;
const AUTH=BUILD_ENV==='production'?'money-drops-production-auth':'money-drops-dev-auth',INSTALL=BUILD_ENV==='production'?'money-drops-production-installation-id':'money-drops-installation-id',CHALLENGE=BUILD_ENV==='production'?'money-drops-production-login-challenge':'money-drops-login-challenge',ENV='money-drops-environment';
const REAUTH=AUTH+'-subscription-notice',SUBSCRIPTION_ERROR='telegram_subscription_required';
let chain=Promise.resolve(),playbackTimer,followupTimer,mediaRevision=0,twitchAuthRevision=0;
let lastHeartbeat;
const PLAYBACK_SAMPLE_MAX_AGE_MS=5000;
const REPEATED_POSITION_GRACE_MS=1000;
const popupFocus=new Map();
let toolbarState,toolbarOffline=false,proofAt=0,proofTabId,proofTimer;
let frozenTotals;
let toolbarRevision=0,toolbarKey='',toolbarWrites=Promise.resolve();
const defaultToolbarIcons={16:'assets/icon-16.png',32:'assets/icon-32.png',48:'assets/icon-48.png',128:'assets/icon-128.png'};
async function refreshToolbar(){
  if(!chrome.action)return;
  const revision=++toolbarRevision;
  try{
    const stored=await chrome.storage.local.get([ENV,AUTH]);
    const demo=BUILD_ENV!=='production'&&stored[ENV]==='demo';
    const media=stored[AUTH]&&!demo?await activeSample():null;
    const view=toolbarBadge({state:toolbarState,media,authenticated:!!stored[AUTH],demo,offline:toolbarOffline,proofAt,proofTabId,production:BUILD_ENV==='production'});
    const key=JSON.stringify(view);
    toolbarWrites=toolbarWrites.catch(()=>{}).then(async()=>{
      if(revision!==toolbarRevision||key===toolbarKey)return;
      // Chrome places its native badge outside the full-size icon. U+2713 is a
      // text checkmark, unlike the emoji-style heavy check that ignores white.
      const badgeText=view.text==='✔'?'✓':view.text;
      await Promise.all([chrome.action.setIcon({path:defaultToolbarIcons}),chrome.action.setBadgeText({text:badgeText}),chrome.action.setBadgeBackgroundColor({color:view.color}),chrome.action.setBadgeTextColor({color:view.textColor||'#ffffff'}),chrome.action.setTitle({title:view.title})]);
      toolbarKey=key;
    });
    await toolbarWrites;
  }catch{/* A closed browser context must not interrupt accounting. */}
}
function toolbarConnectionLost(){toolbarOffline=true;void refreshToolbar();}
function toolbarProof(state,sample,accepted){
  toolbarState={...state,running:accepted.eligible===true};toolbarOffline=false;
  frozenTotals=freezeAccountTotals(toolbarState,frozenTotals);
  proofAt=accepted.eligible?Date.now():0;proofTabId=sample.tabId;
  clearTimeout(proofTimer);
  if(proofAt)proofTimer=setTimeout(()=>void refreshToolbar(),15_050);
  void refreshToolbar();
}
function notifyPopup(){void chrome.runtime.sendMessage({type:'MD_STATE_CHANGED'}).catch(()=>{});}
function queuePlayback(){
  if(!chrome.action)return;
  clearTimeout(playbackTimer);clearTimeout(followupTimer);
  const revision=mediaRevision;
  const sync=async()=>{
    if(revision!==mediaRevision)return;
    const receivedAt=Date.now();
    const sample=await activeSample();
    await sendHeartbeat(sample||{tabId:proofTabId,platform:'Twitch',contentKey:'',position:0,playing:true,visible:false,focused:false,audible:false,seeking:false},{receivedAt,forcePause:!sample,revision});
  };
  playbackTimer=setTimeout(()=>{
    chain=chain.catch(()=>{}).then(sync).catch(()=>{});
    followupTimer=setTimeout(()=>{chain=chain.catch(()=>{}).then(sync).catch(()=>{});},350);
  },60);
}
function playbackContextChanged(){mediaRevision++;void refreshToolbar();queuePlayback();}
if(chrome.action){
  chrome.runtime.onStartup.addListener(playbackContextChanged);
  chrome.runtime.onInstalled.addListener(playbackContextChanged);
  chrome.tabs.onActivated.addListener(playbackContextChanged);
  chrome.tabs.onRemoved.addListener(tabId=>{if(tabId===proofTabId){proofAt=0;clearTimeout(proofTimer);}playbackContextChanged();});
  chrome.tabs.onUpdated.addListener((tabId,change,tab)=>{
    if(!tab.active&&tabId!==proofTabId)return;
    if(change.status||change.url||change.mutedInfo)playbackContextChanged();
    else if(change.audible!==undefined)void refreshToolbar();
  });
  chrome.windows.onFocusChanged.addListener(playbackContextChanged);
  chrome.storage.onChanged.addListener((changes,area)=>{
    if(area!=='local'||(!changes[ENV]&&!changes[AUTH]))return;
    proofAt=0;lastHeartbeat=undefined;clearTimeout(proofTimer);toolbarState=undefined;toolbarOffline=false;frozenTotals=undefined;
    playbackContextChanged();
  });
  chrome.cookies?.onChanged.addListener(({cookie})=>{
    if(cookie.name!=='auth-token'||!['twitch.tv','www.twitch.tv'].includes(cookie.domain.replace(/^\./,'')))return;
    twitchAuthRevision++;
    proofAt=0;clearTimeout(proofTimer);
    playbackContextChanged();notifyPopup();
  });
  playbackContextChanged();
}

chrome.runtime.onConnect.addListener(port=>{
  const sender=port.sender;
  if(port.name!=='MD_POPUP_FOCUS'||sender?.id!==chrome.runtime.id||sender.tab||sender.url?.split('?')[0]!==chrome.runtime.getURL('popup.html'))return;
  let disconnected=false,revision=0;
  port.onDisconnect.addListener(()=>{disconnected=true;revision++;popupFocus.delete(port);playbackContextChanged();});
  port.onMessage.addListener(async message=>{
    const current=++revision,wasFocused=popupFocus.get(port)?.windowId;
    if(message?.focused!==true||!Number.isInteger(message.windowId)||message.windowId<0||typeof message.documentId!=='string'){popupFocus.delete(port);if(wasFocused!==undefined)playbackContextChanged();else void refreshToolbar();return;}
    const documentId=sender.documentId||message.documentId;
    try{
      // Only Chrome's real action popup may compensate for its owner's lost focus.
      const contexts=await chrome.runtime.getContexts({contextTypes:['POPUP'],documentIds:[documentId]});
      if(!disconnected&&current===revision){
        if(contexts.some(context=>context.contextType==='POPUP'&&context.documentId===documentId&&context.documentUrl===sender.url))popupFocus.set(port,{windowId:message.windowId,at:Date.now()});
        else popupFocus.delete(port);
      }
    }catch{if(current===revision)popupFocus.delete(port);}
    if(popupFocus.get(port)?.windowId!==wasFocused)playbackContextChanged();else void refreshToolbar();
  });
});
chrome.storage.local.setAccessLevel({accessLevel:'TRUSTED_CONTEXTS'}).catch(()=>{});
async function installation(){let value=(await chrome.storage.local.get(INSTALL))[INSTALL];if(!value){value=crypto.randomUUID();await chrome.storage.local.set({[INSTALL]:value});}return value;}
async function request(path,body){
  const publicRead=path==='/v1/config'||path==='/v1/channels';
  const stored=publicRead?{}:await chrome.storage.local.get([AUTH,REAUTH]);
  const auth=stored[AUTH];
  if(path==='/v1/me'&&!auth&&stored[REAUTH])throw Object.assign(new Error(stored[REAUTH]),{code:SUBSCRIPTION_ERROR});
  let response;
  try{response=await fetch(API+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(auth?{Authorization:'Bearer '+auth}:{})},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(8000)});}catch{toolbarConnectionLost();throw new Error(BUILD_ENV==='production'?'Сервер временно недоступен. Попробуйте позже.':'Backend недоступен. Запустите dev-стенд.');}
  const serverEnvironment=response.headers.get('X-Money-Drops-Environment');
  if((serverEnvironment&&serverEnvironment!==BUILD_ENV)||(BUILD_ENV==='production'&&!serverEnvironment)){toolbarConnectionLost();throw new Error('Окружение сервера не совпадает со сборкой расширения.');}
  const data=await response.json();
  if(!response.ok){
    if(response.status>=500)toolbarConnectionLost();
    if(response.status===401&&auth){
      if(data.code===SUBSCRIPTION_ERROR){
        await chrome.storage.local.set({[REAUTH]:data.error});
        await chrome.storage.session.remove(CHALLENGE);
      }
      await chrome.storage.local.remove(AUTH);
      notifyPopup();
    }
    throw Object.assign(new Error(data.error||'Ошибка dev-сервера.'),{code:data.code,status:response.status});
  }
  if(path==='/v1/me'){
    toolbarState=data;toolbarOffline=false;void refreshToolbar();
    frozenTotals=freezeAccountTotals(data,frozenTotals);
    return {...data,frozenTotals};
  }
  return data;
}
async function activeSample(){
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  if(!tab?.id||!/^https:\/\/(?:www\.)?twitch\.tv\//.test(tab.url||''))return null;
  try{const sample=await chrome.tabs.sendMessage(tab.id,{type:'MD_GET_SAMPLE'});return await enrich(sample,tab);}catch{return null;}
}
async function twitchSignedIn(tab){
  const revision=twitchAuthRevision;
  try{
    const stores=await chrome.cookies.getAllCookieStores();
    const store=stores.find(store=>store.tabIds.includes(tab.id));
    if(!store)return false;
    // Keep the cookie value inside this function; only the boolean leaves the worker.
    const cookie=await chrome.cookies.get({url:new URL(tab.url).origin+'/',name:'auth-token',storeId:store.id});
    return revision===twitchAuthRevision&&!!cookie?.value&&(cookie.expirationDate===undefined||cookie.expirationDate*1000>Date.now());
  }catch{return false;}
}
async function enrich(sample,tab){
  // MessageSender.tab may be stale by the time a queued sample is processed.
  const current=await chrome.tabs.get(tab.id),window=await chrome.windows.get(current.windowId);
  const focusedPopup=[...popupFocus.values()].some(popup=>popup.windowId===current.windowId&&Date.now()-popup.at<5000);
  const url=new URL(current.url||sample.pageUrl);
  const supported=url.protocol==='https:'&&['twitch.tv','www.twitch.tv'].includes(url.hostname);
  const platform='Twitch',contentKey=url.pathname;
  // Discard live evidence if the tab navigated after the sample was taken.
  const live = supported && /^\/[a-z0-9_]{3,25}\/?$/i.test(contentKey)
    && sample.contentKey === contentKey && sample.live === true;
  const authRevision=twitchAuthRevision;
  const twitchAuthenticated=supported&&sample.twitchGuest!==true&&await twitchSignedIn(current)&&authRevision===twitchAuthRevision;
  return {...sample,twitchAuthenticated,twitchAuthRevision:authRevision,live,playing:sample.playing&&supported,platform,contentKey,tabId:current.id,title:String(current.title||sample.title||'').slice(0,240),pageUrl:current.url||sample.pageUrl||'',visible:sample.visible&&current.active,focused:(window.focused||focusedPopup)&&window.state!=='minimized',audible:sample.audible&&!current.mutedInfo?.muted};
}
function canAccrue(sample){
  return sample?.twitchAuthRevision===twitchAuthRevision && sample.twitchAuthenticated===true
    && sample.live===true && sample.playing===true && sample.visible===true && sample.focused===true
    && sample.audible===true && sample.seeking===false && Number.isFinite(sample.position) && sample.position>=0;
}
async function sendHeartbeat(sample,{receivedAt=Date.now(),forcePause=false,revision=mediaRevision,state,notify=true}={}){
  const isFresh=()=>revision===mediaRevision&&Date.now()-receivedAt<=PLAYBACK_SAMPLE_MAX_AGE_MS;
  // Account and session requests may outlast the sample. Read the same player again before sending proof.
  const refreshSample=async()=>{
    if(isFresh())return true;
    if(forcePause||revision!==mediaRevision)return false;
    const sampledAt=Date.now();
    const current=await activeSample();
    if(!current||current.tabId!==sample.tabId||current.contentKey!==sample.contentKey)return false;
    sample=current;
    receivedAt=sampledAt;
    return isFresh();
  };
  if(!isFresh())return;
  if(BUILD_ENV!=='production'&&(await chrome.storage.local.get(ENV))[ENV]==='demo')return;
  if(!(await chrome.storage.local.get(AUTH))[AUTH])return;
  if(!forcePause&&(await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]?.id!==sample.tabId)return;
  state??=await request('/v1/me');
  if(!await refreshSample())return;
  if(!forcePause&&(await chrome.tabs.query({active:true,lastFocusedWindow:true}))[0]?.id!==sample.tabId)return;
  if(!state.armed&&!state.otherInstallation&&!forcePause&&canAccrue(sample)){
    await request('/v1/sessions/start',{});
    state=await request('/v1/me');
    if(!await refreshSample())return;
  }
  if(!state.armed){if(notify)notifyPopup();return;}
  const previous=lastHeartbeat;
  if(previous&&previous.sessionId===state.sessionId&&previous.tabId===sample.tabId){
    // Content-script messages can queue while a popup command samples the same tab.
    if(receivedAt<previous.receivedAt)return;
    const samePlayback=previous.playable&&canAccrue(sample)&&previous.contentKey===sample.contentKey;
    // A pair of closely spaced reads can observe the same video frame.
    if(samePlayback&&sample.position<=previous.position&&receivedAt-previous.receivedAt<REPEATED_POSITION_GRACE_MS)return;
  }
  const key='md-seq-'+state.sessionId;
  const seq=Math.max((await chrome.storage.session.get(key))[key]||0,state.lastSeq||0)+1;
  await chrome.storage.session.set({[key]:seq});
  if(!isFresh())return;
  // Viewing labels stay in the extension; accounting needs only playback proof.
  const {platform,contentKey,twitchAuthenticated,twitchAuthRevision:authRevision,live,playing,visible,focused,audible,seeking,position}=sample;
  const accepted=await request('/v1/sessions/heartbeat',{id:state.sessionId,seq,sample:{platform,contentKey,twitchAuthenticated:twitchAuthenticated===true&&authRevision===twitchAuthRevision,live,playing,visible,focused,audible,seeking,position}});
  if(!accepted.accepted)return;
  lastHeartbeat={at:Date.now(),receivedAt,sessionId:state.sessionId,tabId:sample.tabId,contentKey,position,playable:canAccrue(sample)};
  toolbarProof(state,sample,accepted);
  if(notify)notifyPopup();
  return accepted;
}
async function command(message){
  switch(message.action){
    case 'config':return request('/v1/config');
    case 'channels':return request('/v1/channels');
    case 'session-history':return request('/v1/sessions/history?'+new URLSearchParams(message.query));
    case 'state': {
      let state = await request('/v1/me');
      const revision = mediaRevision;
      const receivedAt = Date.now();
      const media = await activeSample();
      // Reading the player can succeed even when its periodic messages have stopped.
      if (!state.otherInstallation && canAccrue(media) && receivedAt-(lastHeartbeat?.at??0) >= (state.running ? 5000 : 1000)) {
        const accepted = await sendHeartbeat(media, {state, receivedAt, revision, notify:false});
        if (accepted && (!state.running || !accepted.eligible)) state = await request('/v1/me');
      }
      const running = state.running && media?.live === true && media.twitchAuthenticated === true;
      if (!running) frozenTotals = undefined;
      return {...state,media,running,frozenTotals};
    }
    case 'login':{
      let challenge=(await chrome.storage.session.get(CHALLENGE))[CHALLENGE];
      if(!challenge||challenge.expiresAt<Date.now()){
        challenge=await request('/v1/auth/start',{installationId:await installation()});
        await chrome.storage.session.set({[CHALLENGE]:challenge});
      }
      await chrome.tabs.create({url:challenge.botUrl});return {auth:'channel'};
    }
    case 'poll':{
      const challenge=(await chrome.storage.session.get(CHALLENGE))[CHALLENGE];
      if(!challenge)return {status:'guest'};
      const result=await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken});
      if(result.status==='ready'){await chrome.storage.local.set({[AUTH]:result.token});await chrome.storage.local.remove(REAUTH);await chrome.storage.session.remove(CHALLENGE);}
      return {status:result.status};
    }
    case 'pending':return !!(await chrome.storage.session.get(CHALLENGE))[CHALLENGE];
    case 'channel': {
      const {channelUrl}=await request('/v1/config');
      if(!/^https:\/\/t\.me\/(?:[A-Za-z0-9_]+|(?:\+|joinchat\/)[A-Za-z0-9_-]+)\/?$/.test(channelUrl))throw new Error('Некорректный адрес канала.');
      await chrome.tabs.create({url:channelUrl});
      return {};
    }
    case 'twitch-login':{
      await chrome.tabs.create({url:'https://www.twitch.tv/login'});
      return {};
    }
    case 'telegram':{const config=await request('/v1/config');if(!/^[A-Za-z0-9_]+$/.test(config.botUsername||''))throw new Error('Бот ещё не настроен.');await chrome.tabs.create({url:'https://t.me/'+config.botUsername});return {};}
    case 'logout':try{if((await chrome.storage.local.get(AUTH))[AUTH])await request('/v1/logout',{});}finally{await chrome.storage.local.remove(AUTH);await chrome.storage.session.remove(CHALLENGE);}return {};
    case 'admin':if(BUILD_ENV==='production')throw new Error('Команда недоступна.');await chrome.tabs.create({url:API+'/admin'});return {};
    default:throw new Error('Неизвестная команда.');
  }
}
chrome.runtime.onMessage.addListener((message,sender,respond)=>{
  if(sender.id!==chrome.runtime.id)return false;
  if(message.type==='MD_SAMPLE'&&sender.tab&&/^https:\/\/(?:www\.)?twitch\.tv\//.test(sender.url||'')){
    const receivedAt=Date.now(),revision=mediaRevision;
    chain=chain.catch(()=>{}).then(async()=>{if(revision===mediaRevision&&Date.now()-receivedAt<=PLAYBACK_SAMPLE_MAX_AGE_MS)await sendHeartbeat(await enrich(message.sample,sender.tab),{receivedAt,revision});}).then(()=>respond({ok:true})).catch(()=>respond({ok:false}));return true;
  }
  if(message.type==='MD_COMMAND'&&sender.url?.split('?')[0]===chrome.runtime.getURL('popup.html')){
    // Public reads must stay responsive while a playback/account command waits.
    const publicRead=message.action==='channels'||message.action==='config';
    const result=publicRead?command(message):chain.catch(()=>{}).then(()=>command(message));
    if(!publicRead)chain=result;
    result.then(value=>respond({ok:true,value}),error=>respond({ok:false,error:error.message,code:error.code,status:error.status}));
    return true;
  }
  return false;
});
