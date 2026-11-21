import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toolbarBadge, needsManualStart, viewingStatus } from '../toolbar.js';
const active={authenticated:true,state:{armed:true,running:true,balanceMicro:12_480_000},media:{tabId:7,twitchAuthenticated:true,live:true,playing:true,visible:true,focused:true,audible:true,seeking:false},proofTabId:7,proofAt:100000,now:105000};
test('toolbar confirms active playback and includes the actual balance in its tooltip',()=>{
  const view=toolbarBadge(active);assert.equal(view.text,'✔');assert.equal(view.color,'#15803d');assert.match(view.title,/Начисления идут/);assert.match(view.title,/Баллы активности — 12,48/);
});
test('toolbar cannot show green for stale proof, a different tab or ineligible playback',()=>{
  assert.equal(toolbarBadge({...active,now:115000}).text,'II');assert.equal(toolbarBadge({...active,proofAt:0}).text,'II');
  assert.equal(toolbarBadge({...active,media:null}).text,'II');assert.equal(toolbarBadge({...active,proofTabId:8}).text,'II');
  for(const key of ['live','playing','visible','focused','audible'])assert.equal(toolbarBadge({...active,media:{...active.media,[key]:false}}).text,'II');
  assert.equal(toolbarBadge({...active,media:{...active.media,seeking:true}}).text,'II');
  assert.match(toolbarBadge({...active,media:{...active.media,audible:false}}).title,/Выключен звук/);
  for(const [contentKey,reason] of [['/channel/clip/Example','Клипы не засчитываются'],['/videos/123','Записи эфиров не засчитываются']]){
    const view=toolbarBadge({...active,media:{...active.media,live:false,contentKey}});
    assert.equal(view.text,'II');
    assert.ok(view.title.includes(reason));
  }
});
test('toolbar requests login on logout, manual collection on stop, and separates demo and errors',()=>{
  const guest=toolbarBadge({...active,authenticated:false});assert.equal(guest.text,'!');assert.doesNotMatch(guest.title,/12,48/);
  const stopped=toolbarBadge({...active,state:{...active.state,armed:false,running:false}});
  assert.equal(stopped.text,'!');assert.equal(stopped.outline,true);assert.match(stopped.title,/Копить баллы/);
  assert.equal(toolbarBadge({...active,demo:true}).text,'D');assert.doesNotMatch(toolbarBadge({...active,demo:true}).title,/12,48/);
  const offline=toolbarBadge({...active,offline:true});assert.equal(offline.text,'!');assert.match(offline.title,/Нет связи/);
  assert.equal(toolbarBadge({...active,state:{...active.state,otherInstallation:true}}).text,'II');
});
test('manual collection reminder requires every viewing condition and never competes with autostart',()=>{
  const state={armed:false,running:false,plan:'free',autoStart:true};
  assert.equal(needsManualStart(state,active.media,active.now),true);
  for(const key of ['twitchAuthenticated','live','playing','visible','focused','audible']){
    for(const value of [false,undefined])assert.equal(needsManualStart(state,{...active.media,[key]:value},active.now),false,key);
  }
  assert.equal(needsManualStart(state,{...active.media,seeking:true},active.now),false);
  for(const override of [{armed:true},{running:true},{otherInstallation:true},{serverError:'offline'}])assert.equal(needsManualStart({...state,...override},active.media,active.now),false);
  for(const plan of ['auto','boost']){
    const paid={...state,plan,planUntil:active.now+10000};
    assert.equal(needsManualStart(paid,active.media,active.now),false);
    assert.equal(needsManualStart({...paid,autoStart:false},active.media,active.now),true);
    assert.equal(needsManualStart({...paid,planUntil:active.now-1},active.media,active.now),true);
  }
  assert.equal(needsManualStart(undefined,active.media,active.now),false);
});

const bonus={...active,state:{...active.state,channelKey:'stariy_bog',channelMultiplier:1.5,serverRateMicro:150000000},media:{...active.media,contentKey:'/stariy_bog'}};
test('bonus streamer gets a white four-point mark on plum with the actual factor and rate',()=>{
  const view=toolbarBadge(bonus);assert.equal(view.text,'✦');assert.equal(view.color,'#503079');assert.equal(view.textColor,'#ffffff');assert.match(view.title,/Бонусный канал ×1,5/);assert.match(view.title,/150 баллов\/час/);assert.match(view.title,/Баллы активности — 12,48/);
  const combined=toolbarBadge({...bonus,state:{...bonus.state,plan:'boost',rewardMultiplier:3,serverRateMicro:300000000}});assert.match(combined.title,/канал ×1,5/);assert.match(combined.title,/300 баллов\/час/);
});
test('paid Boost alone and a stale channel identity never masquerade as a bonus streamer',()=>{
  assert.equal(toolbarBadge({...active,state:{...active.state,plan:'boost',channelMultiplier:1,rewardMultiplier:2}}).text,'✔');
  assert.equal(toolbarBadge({...bonus,media:{...bonus.media,contentKey:'/another_streamer'}}).text,'✔');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,channelKey:''}}).text,'✔');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,channelMultiplier:1}}).text,'✔');
});
test('pause, stale proof, errors, demo and logout always override the bonus mark',()=>{
  assert.equal(toolbarBadge({...bonus,now:115000}).text,'II');
  assert.equal(toolbarBadge({...bonus,media:{...bonus.media,audible:false}}).text,'II');
  assert.equal(toolbarBadge({...bonus,offline:true}).text,'!');
  assert.equal(toolbarBadge({...bonus,demo:true}).text,'D');
  assert.equal(toolbarBadge({...bonus,authenticated:false}).text,'!');
  assert.equal(toolbarBadge({...bonus,state:{...bonus.state,armed:false,running:false}}).text,'!');
});
test('guest and unverified Twitch viewers always get a red login status',()=>{
  for(const twitchAuthenticated of [false,undefined,null,'true']){
    for(const fixture of [active,bonus,{...active,state:{armed:false}}]){
      const badge=toolbarBadge({...fixture,media:{...fixture.media,twitchAuthenticated}});
      assert.equal(badge.text,'!');assert.equal(badge.color,'#b91c1c');assert.match(badge.title,/Войдите в Twitch/);
    }
  }
});

test('stopped sessions retain every popup warning on the toolbar',()=>{
  const state={...active.state,armed:false,running:false};
  const cases=[
    [{live:false},'Откройте прямой эфир'],
    [{playing:false},'Видео на паузе'],
    [{visible:false},'Вкладка неактивна'],
    [{focused:false},'Вкладка неактивна'],
    [{audible:false},'Выключен звук'],
    [{seeking:true},'Перемотка видео']
  ];
  for(const [override,reason] of cases){
    const media={...active.media,...override};
    const popup=viewingStatus(state,media,active.now);
    const badge=toolbarBadge({...active,state,media});
    assert.equal(popup.kind,'paused');assert.equal(popup.reason,reason);
    assert.equal(badge.text,'II');assert.equal(badge.color,'#b45309');
    assert.ok(badge.title.includes(popup.reason));
  }
  const disconnected=toolbarBadge({...active,state,media:null});
  assert.equal(disconnected.text,'II');assert.equal(disconnected.color,'#64748b');
  assert.match(disconnected.title,/Не запущено/);
  assert.equal(viewingStatus({...state,serverError:'offline'},active.media).kind,'error');
  assert.equal(toolbarBadge({...active,state:{...state,serverError:'offline'}}).text,'!');
});
