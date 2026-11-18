import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolbarBadge } from '../toolbar.js';
const active={authenticated:true,state:{armed:true,running:true,balanceMicro:12_480_000},media:{tabId:7,live:true,playing:true,visible:true,focused:true,audible:true,seeking:false},proofTabId:7,proofAt:100000,now:105000};
test('toolbar confirms active playback and includes the actual balance in its tooltip',()=>{
  const view=toolbarBadge(active);assert.equal(view.text,'✓');assert.equal(view.color,'#15803d');assert.match(view.title,/Начисления идут/);assert.match(view.title,/12,48 монет/);
});
test('toolbar cannot show green for stale proof, a different tab or ineligible playback',()=>{
  assert.equal(toolbarBadge({...active,now:115000}).text,'II');assert.equal(toolbarBadge({...active,proofAt:0}).text,'II');
  assert.equal(toolbarBadge({...active,media:null}).text,'II');assert.equal(toolbarBadge({...active,proofTabId:8}).text,'II');
  for(const key of ['live','playing','visible','focused','audible'])assert.equal(toolbarBadge({...active,media:{...active.media,[key]:false}}).text,'II');
  assert.equal(toolbarBadge({...active,media:{...active.media,seeking:true}}).text,'II');
  assert.match(toolbarBadge({...active,media:{...active.media,audible:false}}).title,/Звук выключен/);
  for(const [contentKey,reason] of [['/channel/clip/Example','Клипы не засчитываются'],['/videos/123','Записи эфиров не засчитываются']]){
    const view=toolbarBadge({...active,media:{...active.media,live:false,contentKey}});
    assert.equal(view.text,'II');
    assert.ok(view.title.includes(reason));
  }
});
test('toolbar clears on logout or stop, separates demo, and reports connection errors',()=>{
  const guest=toolbarBadge({...active,authenticated:false});assert.equal(guest.text,'');assert.doesNotMatch(guest.title,/12,48/);
  assert.equal(toolbarBadge({...active,state:{...active.state,armed:false,running:false}}).text,'');
  assert.equal(toolbarBadge({...active,demo:true}).text,'D');assert.doesNotMatch(toolbarBadge({...active,demo:true}).title,/12,48/);
  const offline=toolbarBadge({...active,offline:true});assert.equal(offline.text,'!');assert.match(offline.title,/Нет связи/);
  assert.equal(toolbarBadge({...active,state:{...active.state,otherInstallation:true}}).text,'II');
});

const bonus={...active,state:{...active.state,channelKey:'stariy_bog',channelMultiplier:1.5,serverRateMicro:150000000},media:{...active.media,contentKey:'/stariy_bog'}};
test('bonus streamer gets a gold enhanced check on violet with the actual factor and rate',()=>{
  const view=toolbarBadge(bonus);assert.equal(view.text,'✓+');assert.equal(view.color,'#6d28d9');assert.equal(view.textColor,'#ffe29a');assert.match(view.title,/Бонусный канал ×1,5/);assert.match(view.title,/150 монет\/час/);assert.match(view.title,/12,48 монет/);
  const combined=toolbarBadge({...bonus,state:{...bonus.state,plan:'boost',rewardMultiplier:3,serverRateMicro:300000000}});assert.match(combined.title,/канал ×1,5/);assert.match(combined.title,/300 монет\/час/);
});
test('paid Boost alone and a stale channel identity never masquerade as a bonus streamer',()=>{
  assert.equal(toolbarBadge({...active,state:{...active.state,plan:'boost',channelMultiplier:1,rewardMultiplier:2}}).text,'✓');
  assert.equal(toolbarBadge({...bonus,media:{...bonus.media,contentKey:'/another_streamer'}}).text,'✓');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,channelKey:''}}).text,'✓');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,channelMultiplier:1}}).text,'✓');
});
test('pause, stale proof, errors, demo and logout always override the enhanced bonus check',()=>{
  assert.equal(toolbarBadge({...bonus,now:115000}).text,'II');
  assert.equal(toolbarBadge({...bonus,media:{...bonus.media,audible:false}}).text,'II');
  assert.equal(toolbarBadge({...bonus,offline:true}).text,'!');
  assert.equal(toolbarBadge({...bonus,demo:true}).text,'D');
  assert.equal(toolbarBadge({...bonus,authenticated:false}).text,'');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,armed:false}}).text,'');
});
