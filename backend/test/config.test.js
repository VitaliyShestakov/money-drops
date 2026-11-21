import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configFromEnv, publicApiUrl } from '../src/config.js';
import { eligibleSample,sameSecret } from '../src/service.js';
const prod={APP_ENV:'production',API_PUBLIC_URL:'https://api.money-drops.example',DATABASE_URL:'postgresql://prod/db',ADMIN_TOKEN:'production-fixture-key-at-least-32-characters',TELEGRAM_BOT_USERNAME:'money_drops_bot',TELEGRAM_BOT_TOKEN:'fixture-only',TELEGRAM_CHANNEL_ID:'@money_drops_app',TELEGRAM_CHANNEL_URL:'https://t.me/money_drops_app',ALLOWED_ORIGINS:'chrome-extension://'+'a'.repeat(32)};
test('Telegram channel lists preserve the legacy default and support private invites',()=>{
  assert.deepEqual(configFromEnv(prod).requiredChannels,[
    {id:prod.TELEGRAM_CHANNEL_ID,url:prod.TELEGRAM_CHANNEL_URL,title:'Канал MoneyDrops'},
  ]);
  const main={id:'@official',url:'https://t.me/official',title:'Основной канал'};
  const privateChannel={id:-1001234567890,url:'https://t.me/+invite_test'};
  const config=configFromEnv({...prod,TELEGRAM_CHANNEL_ID:'',TELEGRAM_CHANNEL_URL:'',
    TELEGRAM_REQUIRED_CHANNELS:JSON.stringify([main,privateChannel])});
  assert.deepEqual(config.requiredChannels,[main,{...privateChannel,id:String(privateChannel.id),title:'Канал 2'}]);
  assert.equal(config.channelUrl,main.url);
  for(const invalid of ['[','[]',JSON.stringify([main,main]),JSON.stringify([{...main,url:'https://other.example/official'}])]){
    assert.throws(()=>configFromEnv({...prod,TELEGRAM_REQUIRED_CHANNELS:invalid}),/TELEGRAM_REQUIRED_CHANNELS/);
  }
});
test('environments and positive safe budgets are validated',()=>{
  assert.throws(()=>configFromEnv({APP_ENV:'staging'}));
  assert.throws(()=>configFromEnv({REWARD_MONTHLY_MICRO:'-1'}));
  assert.equal(configFromEnv({}).devAuth,false);
  assert.equal(configFromEnv({}).environment,'development');
  assert.equal(configFromEnv({APP_ENV:'test'}).environment,'test');
});
test('production rejects dev bypass, local HTTP, missing credentials and wildcard origins',()=>{
  const config=configFromEnv(prod);assert.equal(config.environment,'production');assert.equal(config.devAuth,false);assert.equal(config.money,'test_only');
  for(const values of [
    {DEV_AUTH_ENABLED:'true'}, {DEV_AUTH_ENABLED:'1'}, {API_PUBLIC_URL:'http://api.money-drops.example'},
    {API_PUBLIC_URL:'https://localhost'}, {API_PUBLIC_URL:'https://127.0.0.1'},
    {ADMIN_TOKEN:''}, {ADMIN_TOKEN:'',DEV_ADMIN_TOKEN:prod.ADMIN_TOKEN}, {DATABASE_URL:''},
    {TELEGRAM_BOT_USERNAME:'money_drops_dev_bot'}, {TELEGRAM_BOT_TOKEN:''},
    {ALLOWED_ORIGINS:'*'}, {ALLOWED_ORIGINS:''}, {ALLOWED_ORIGINS:'chrome-extension://*'},
    {ALLOWED_ORIGINS:prod.ALLOWED_ORIGINS+',http://localhost:8012'}
  ])assert.throws(()=>configFromEnv({...prod,...values}));
});
test('API URLs cannot hide credentials, paths or non-HTTP schemes',()=>{
  for(const url of ['javascript:alert(1)','https://user:pass@api.example','https://api.example/v1','https://api.example?key=secret'])assert.throws(()=>publicApiUrl(url,true));
});
test('playback requires visible, focused, audible and progressing-capable video',()=>{
  const sample={platform:'Twitch',twitchAuthenticated:true,live:true,contentKey:'/channel',playing:true,visible:true,focused:true,audible:true,seeking:false,position:12};
  assert.ok(eligibleSample(sample));
  for(const twitchAuthenticated of [false,undefined,null,'true',1])assert.equal(eligibleSample({...sample,twitchAuthenticated}),false);
  for(const key of ['playing','visible','focused','audible'])assert.equal(eligibleSample({...sample,[key]:false}),false);
  assert.equal(eligibleSample({...sample,seeking:true}),false);
  assert.equal(eligibleSample({...sample,position:NaN}),false);
  for(const platform of ['other','twitch','',null,123])assert.equal(eligibleSample({...sample,platform}),false);
});
test('empty admin credentials never authorize a request',()=>{
  assert.equal(sameSecret('',''),false);assert.equal(sameSecret('a','b'),false);assert.equal(sameSecret('abc','abc'),true);
});

test('Mini App launch addresses require clean HTTPS URLs',()=>{assert.equal(configFromEnv({MINIAPP_PUBLIC_URL:'https://mini.example/miniapp/'}).miniappUrl,'https://mini.example/miniapp/');for(const MINIAPP_PUBLIC_URL of ['http://mini.example/miniapp/','https://user:pass@mini.example/','https://mini.example/?token=secret','https://mini.example/#secret'])assert.throws(()=>configFromEnv({MINIAPP_PUBLIC_URL}));});
