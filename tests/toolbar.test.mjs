import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolbarBadge } from '../toolbar.js';
const active={authenticated:true,state:{armed:true,running:true,balanceMicro:12_480_000},media:{tabId:7,playing:true,visible:true,focused:true,audible:true,seeking:false},proofTabId:7,proofAt:100000,now:105000};
test('toolbar confirms active playback and includes the actual balance in its tooltip',()=>{
  const view=toolbarBadge(active);assert.equal(view.text,'✓');assert.equal(view.color,'#15803d');assert.match(view.title,/Начисления идут/);assert.match(view.title,/12,48 монет/);
});
test('toolbar cannot show green for stale proof, a different tab or ineligible playback',()=>{
  assert.equal(toolbarBadge({...active,now:115000}).text,'II');assert.equal(toolbarBadge({...active,proofAt:0}).text,'II');
  assert.equal(toolbarBadge({...active,media:null}).text,'II');assert.equal(toolbarBadge({...active,proofTabId:8}).text,'II');
  for(const key of ['playing','visible','focused','audible'])assert.equal(toolbarBadge({...active,media:{...active.media,[key]:false}}).text,'II');
  assert.equal(toolbarBadge({...active,media:{...active.media,seeking:true}}).text,'II');
  assert.match(toolbarBadge({...active,media:{...active.media,audible:false}}).title,/Звук выключен/);
});
test('toolbar clears on logout or stop, separates demo, and reports connection errors',()=>{
  const guest=toolbarBadge({...active,authenticated:false});assert.equal(guest.text,'');assert.doesNotMatch(guest.title,/12,48/);
  assert.equal(toolbarBadge({...active,state:{...active.state,armed:false,running:false}}).text,'');
  assert.equal(toolbarBadge({...active,demo:true}).text,'D');assert.doesNotMatch(toolbarBadge({...active,demo:true}).title,/12,48/);
  const offline=toolbarBadge({...active,offline:true});assert.equal(offline.text,'!');assert.match(offline.title,/Нет связи/);
  assert.equal(toolbarBadge({...active,state:{...active.state,otherInstallation:true}}).text,'II');
});
