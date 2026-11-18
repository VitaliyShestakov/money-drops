import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
const source=(await readFile(new URL('../background.js',import.meta.url),'utf8')).replace("import { toolbarBadge } from './toolbar.js';",'').replace("import { API_URL, BUILD_ENV } from './runtime-config.js';", "const API_URL='http://127.0.0.1:3000', BUILD_ENV='development';");
const event=()=>({listeners:[],addListener(fn){this.listeners.push(fn);},async emit(value){await Promise.all(this.listeners.map(fn=>fn(value)));}});
function fixture(){
  let now=1000;
  const tab={id:1,windowId:10,url:'https://www.twitch.tv/test_channel',active:true,mutedInfo:{muted:false}},window={id:10,focused:false,state:'normal'};
  const contexts=[{documentId:'popup-document',contextType:'POPUP',windowId:-1,documentUrl:'chrome-extension://extension/popup.html'}];
  const onConnect=event(),chrome={runtime:{id:'extension',getURL:path=>'chrome-extension://extension/'+path,onConnect,onMessage:event(),getContexts:async({documentIds})=>contexts.filter(context=>documentIds.includes(context.documentId))},storage:{local:{setAccessLevel:async()=>{}}},tabs:{get:async()=>({...tab})},windows:{get:async()=>({...window})}};
  const context=vm.createContext({chrome,URL,Date:{now:()=>now}});vm.runInContext(source,context);
  const sample={contentKey:'/test_channel',live:true,visible:true,audible:true,playing:true};
  const enrich=async()=>{context.testSample=sample;context.testTab={id:1,windowId:99,active:false,mutedInfo:{muted:true}};return vm.runInContext('enrich(testSample,testTab)',context);};
  const connect=async(documentId='popup-document')=>{
    const port={name:'MD_POPUP_FOCUS',sender:{id:'extension',documentId,url:'chrome-extension://extension/popup.html'},onMessage:event(),onDisconnect:event()};await onConnect.emit(port);return port;
  };
  return {context,enrich,connect,tab,window,contexts,setTime:value=>{now=value;}};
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
