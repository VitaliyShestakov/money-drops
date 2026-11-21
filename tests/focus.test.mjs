import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { freezeAccountTotals } from '../model.js';
const source=(await readFile(new URL('../background.js',import.meta.url),'utf8')).replace("import { toolbarBadge } from './toolbar.js';",'').replace("import { freezeAccountTotals } from './model.js';",'').replace("import { API_URL, BUILD_ENV } from './runtime-config.js';", "const API_URL='http://127.0.0.1:3000', BUILD_ENV='development';");
const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);},async emit(value){await Promise.all(this.listeners.map(fn=>fn(value)));}});
function fixture(){
  let now=1000;
  const tab={id:1,windowId:10,url:'https://www.twitch.tv/test_channel',active:true,mutedInfo:{muted:false}},window={id:10,focused:false,state:'normal'};
  const contexts=[{documentId:'popup-document',contextType:'POPUP',windowId:-1,documentUrl:'chrome-extension://extension/popup.html'}];
  const onConnect=event(),chrome={runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onConnect,onMessage:event(),getContexts:async({documentIds})=>contexts.filter(context=>documentIds.includes(context.documentId))},storage:{local:{setAccessLevel:async()=>{}}},cookies:{getAllCookieStores:async()=>[{id:'normal',tabIds:[tab.id]}],get:async()=>({value:'fixture-only',session:true})},tabs:{get:async()=>({...tab})},windows:{get:async()=>({...window})}};
  const context=vm.createContext({chrome,URL,Date:{now:()=>now},freezeAccountTotals});vm.runInContext(source,context);
  const sample={twitchGuest:false,contentKey:'/test_channel',live:true,visible:true,audible:true,playing:true};
  const enrich=async()=>{context.testSample=sample;context.testTab={id:1,windowId:99,active:false,mutedInfo:{muted:true}};return vm.runInContext('enrich(testSample,testTab)',context);};
  const connect=async(documentId='popup-document')=>{
    const port={name:'MD_POPUP_FOCUS',sender:{id:'extension',documentId,url:'chrome-extension://extension/popup.html'},onMessage:event(),onDisconnect:event()};await onConnect.emit(port);return port;
  };
  return {context,enrich,connect,tab,window,contexts,chrome,sample,setTime:value=>{now=value;}};
}
test('native popup focus keeps its active media tab eligible when the owning window loses focus',async()=>{
  const f=fixture();assert.equal((await f.enrich()).focused,false);
  const port=await f.connect();await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});
  const current=await f.enrich();assert.equal(current.focused,true);assert.equal(current.visible,true);assert.equal(current.audible,true);
  await port.onMessage.emit({focused:false,windowId:10});assert.equal((await f.enrich()).focused,false);
});
test('popup compensation does not allow inactive tabs, minimized windows or another browser window',async()=>{
  const f=fixture(),port=await f.connect();await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});
  f.tab.active=false;assert.equal((await f.enrich()).visible,false);f.tab.active=true;
  f.window.state='minimized';assert.equal((await f.enrich()).focused,false);f.window.state='normal';
  await port.onMessage.emit({focused:true,windowId:20,documentId:'popup-document'});assert.equal((await f.enrich()).focused,false);
});
test('closing or stale popup focus cannot leave a background window eligible',async()=>{
  const f=fixture(),port=await f.connect();await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});
  await port.onDisconnect.emit();assert.equal((await f.enrich()).focused,false);
  await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});assert.equal((await f.enrich()).focused,false);
  const second=await f.connect();await second.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});f.setTime(6000);assert.equal((await f.enrich()).focused,false);
});
test('an extension page opened as a regular tab cannot claim native popup focus',async()=>{
  const f=fixture(),port=await f.connect('tab-document');f.contexts.push({documentId:'tab-document',contextType:'TAB'});
  await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});assert.equal((await f.enrich()).focused,false);
});

test('Chrome popup ports without sender.documentId use their verified active popup document',async()=>{
  const f=fixture(),port=await f.connect();delete port.sender.documentId;
  await port.onMessage.emit({focused:true,windowId:10,documentId:'popup-document'});assert.equal((await f.enrich()).focused,true);
});

test('accounting identifies the channel from Chrome tab URL rather than page-provided labels',async()=>{
  const f=fixture();assert.equal((await f.enrich()).contentKey,'/test_channel');
  f.tab.url='https://www.twitch.tv/Another_Channel';assert.equal((await f.enrich()).contentKey,'/Another_Channel');
});

test('a tab navigating away from a supported site cannot keep its old playback proof eligible',async()=>{
  const f=fixture();f.tab.url='https://example.org/test_channel';assert.equal((await f.enrich()).playing,false);
});

test('public channel and config reads complete even while the account command queue is blocked',{timeout:1000},async()=>{
  const f=fixture();vm.runInContext('chain=new Promise(()=>{});command=async message=>({action:message.action});',f.context);
  for(const action of ['channels','config']){
    const response=await new Promise(resolve=>f.context.chrome.runtime.onMessage.listeners[0]({type:'MD_COMMAND',action},{id:'extension',url:'chrome-extension://extension/popup.html'},resolve));
    assert.equal(response.ok,true);assert.equal(response.value.action,action);
  }
});

test('live proof from a previous page cannot survive same-tab navigation',async()=>{
  const f=fixture();
  assert.equal((await f.enrich()).live,true);
  for(const path of ['/test_channel/clip/Example','/videos/123','/another_channel']){
    f.tab.url='https://www.twitch.tv'+path;
    assert.equal((await f.enrich()).live,false);
  }
});
test('Twitch authentication comes from the current tab cookie store, never the page sample',async()=>{
  const f=fixture();assert.equal((await f.enrich()).twitchAuthenticated,true);
  f.sample.twitchAuthenticated=true;
  f.chrome.cookies.get=async()=>null;
  assert.equal((await f.enrich()).twitchAuthenticated,false);
  f.chrome.cookies.get=async()=>({value:'fixture-only'});
  f.sample.twitchGuest=true;assert.equal((await f.enrich()).twitchAuthenticated,false);
  f.sample.twitchGuest=false;
  f.chrome.cookies.getAllCookieStores=async()=>[{id:'normal',tabIds:[9]},{id:'incognito',tabIds:[1]}];
  f.chrome.cookies.get=async details=>{assert.equal(details.storeId,'incognito');assert.equal(details.name,'auth-token');return null;};
  assert.equal((await f.enrich()).twitchAuthenticated,false);
  f.chrome.cookies.getAllCookieStores=async()=>[{id:'normal',tabIds:[9]}];
  f.chrome.cookies.get=async()=>assert.fail('must not use another tab cookie store');
  assert.equal((await f.enrich()).twitchAuthenticated,false);
});
test('missing permissions, expired cookies and logout during a cookie read fail closed',async()=>{
  const f=fixture();
  f.chrome.cookies.get=async()=>({value:'fixture-only',expirationDate:.5});
  assert.equal((await f.enrich()).twitchAuthenticated,false);
  f.chrome.cookies.get=async()=>{vm.runInContext('twitchAuthRevision++',f.context);return {value:'fixture-only'};};
  assert.equal((await f.enrich()).twitchAuthenticated,false);
  f.chrome.cookies.get=async()=>{throw new Error('Permission unavailable');};
  assert.equal((await f.enrich()).twitchAuthenticated,false);
});
test('guest Twitch samples cannot autostart a paid plan and stale login proof is stripped from heartbeats',async()=>{
  const f=fixture(),requests=[];
  f.chrome.storage.local.get=async()=>({'money-drops-dev-auth':'app-fixture-token'});
  f.chrome.storage.session={get:async()=>({}),set:async()=>{}};
  f.chrome.tabs.query=async()=>[f.tab];
  f.context.fixtureState={armed:false,autoStart:true,plan:'boost',sessionId:'fixture-session'};
  f.context.fixtureRequest=async(path,body)=>{requests.push({path,body});return path==='/v1/me'?f.context.fixtureState:{accepted:true};};
  vm.runInContext('request=fixtureRequest;notifyPopup=()=>{};toolbarProof=()=>{};',f.context);
  const signedIn=await f.enrich();
  f.context.fixtureSample={...signedIn,tabId:1,position:1,seeking:false,twitchAuthenticated:false};
  await vm.runInContext('sendHeartbeat(fixtureSample)',f.context);
  assert.deepEqual(requests.map(value=>value.path),['/v1/me']);
  requests.length=0;
  f.context.fixtureState={...f.context.fixtureState,armed:true};
  f.context.fixtureSample={...signedIn,tabId:1,position:2,seeking:false,secret:'must-never-leave-worker'};
  vm.runInContext('twitchAuthRevision++',f.context);
  await vm.runInContext('sendHeartbeat(fixtureSample)',f.context);
  const heartbeat=requests.find(value=>value.path==='/v1/sessions/heartbeat');
  assert.equal(heartbeat.body.sample.twitchAuthenticated,false);
  assert.equal(JSON.stringify(heartbeat).includes('must-never-leave-worker'),false);
  assert.equal(Object.hasOwn(heartbeat.body.sample,'twitchAuthRevision'),false);
});

test('toolbar keeps the original full-size icon and lets Chrome overlay each status badge',async()=>{
  const f=fixture(),writes=[];
  f.chrome.storage.local.get=async()=>({'money-drops-dev-auth':{token:'fixture'}});
  f.chrome.action=Object.fromEntries(['setIcon','setBadgeText','setBadgeBackgroundColor','setBadgeTextColor','setTitle'].map(method=>[method,async value=>writes.push({method,value})]));
  f.context.toolbarBadge=()=>f.context.testBadge;
  vm.runInContext('activeSample=async()=>null',f.context);
  for(const text of ['✔','II','!','✦','D']){
    writes.length=0;
    f.context.testBadge={text,color:'#15803d',textColor:'#ffffff',title:'Status '+text};
    await vm.runInContext('refreshToolbar()',f.context);
    const icon=writes.find(w=>w.method==='setIcon').value;
    assert.equal(icon.path[16],'assets/icon-16.png');
    assert.equal(icon.path[128],'assets/icon-128.png');
    assert.equal(icon.imageData,undefined);
    assert.equal(writes.find(w=>w.method==='setBadgeText').value.text,text==='✔'?'✓':text);
    assert.equal(writes.find(w=>w.method==='setBadgeTextColor').value.color,'#ffffff');
  }
});

test('stop cancels an unsent playback sample and closes without submitting a final one',async()=>{
  const f=fixture(),requests=[];
  f.chrome.tabs.query=async()=>[f.tab];
  f.chrome.storage.local.get=async()=>({'money-drops-dev-auth':{token:'fixture'}});
  f.chrome.storage.session={get:async()=>({}),set:async()=>{}};
  f.context.fixtureSample={tabId:1,platform:'Twitch',contentKey:'/test_channel',position:8,twitchAuthRevision:0,twitchAuthenticated:true,playing:true,live:true,visible:true,focused:true,audible:true,seeking:false};
  let releaseRead, readStarted;
  const firstRead=new Promise(resolve=>{readStarted=resolve;});
  let armed=true;
  f.context.fixtureRequest=async(path,body)=>{
    requests.push({path,body});
    if(path==='/v1/me'){
      if(requests.length===1) await new Promise(resolve=>{releaseRead=resolve;readStarted();});
      return {sessionId:'current',armed};
    }
    if(path==='/v1/sessions/stop')armed=false;
    return {eligible:true};
  };
  vm.runInContext('request=fixtureRequest;activeSample=async()=>fixtureSample;enrich=async()=>fixtureSample;toolbarProof=()=>{};',f.context);
  const listener=f.chrome.runtime.onMessage.listeners[0];
  const send=(message,sender)=>new Promise(resolve=>listener(message,{...sender,id:'extension'},resolve));
  const sample=send({type:'MD_SAMPLE',sample:{}},{tab:f.tab,url:f.tab.url});
  await firstRead;
  const stop=send({type:'MD_COMMAND',action:'stop',sessionId:'current'},{url:'chrome-extension://extension/popup.html'});
  releaseRead();
  assert.equal((await sample).ok,true);
  assert.equal((await stop).ok,true);
  assert.deepEqual(requests.map(request=>request.path),['/v1/me','/v1/sessions/stop','/v1/me']);
  assert.equal(requests[1].body.id,'current');
});

test('revocation clears browser credentials and preserves the re-login notice across popup opens',async()=>{
  const f=fixture();
  const auth='money-drops-dev-auth',challenge='money-drops-login-challenge';
  const local={[auth]:'test-token'},session={[challenge]:'pending-login'};
  function area(values){
    return {
      get:async keys=>Object.fromEntries([keys].flat().map(key=>[key,values[key]])),
      set:async update=>Object.assign(values,update),
      remove:async key=>{delete values[key];},
    };
  }
  f.chrome.storage.local=area(local);
  f.chrome.storage.session=area(session);
  f.chrome.runtime.sendMessage=async()=>{};
  let requests=0;
  f.context.AbortSignal=AbortSignal;
  f.context.fetch=async()=>{
    requests++;
    return {ok:false,status:401,headers:{get:()=>null},json:async()=>({code:'telegram_subscription_required',error:'Войдите заново.'})};
  };
  const command=()=>vm.runInContext("command({action:'state'})",f.context);
  await assert.rejects(command(),{code:'telegram_subscription_required'});
  assert.equal(local[auth],undefined);
  assert.equal(session[challenge],undefined);
  await assert.rejects(command(),{code:'telegram_subscription_required',message:'Войдите заново.'});
  assert.equal(requests,1);
});
