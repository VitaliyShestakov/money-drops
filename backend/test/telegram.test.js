import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Telegram} from '../src/telegram.js';

const code='A'.repeat(24);
const requiredChannels=[
  {id:'@fixture',url:'https://t.me/fixture',title:'Канал MoneyDrops'},
  {id:'-1001234567890',url:'https://t.me/+test_invite',title:'Новости'},
];
function fixture(miniappUrl='',channels){
  const calls=[];
  const service={claim:async()=>true,approve:async()=>true};
  const bot=new Telegram({miniappUrl,requiredChannels:channels,channelId:'@fixture',channelUrl:'https://t.me/fixture',botUsername:'fixture_bot',environment:'development'},service);
  bot.call=async(method,body)=>{calls.push({method,body});return method==='getChatMember'?{status:'member'}:{};};
  return {bot,service,calls};
}
const message=text=>({message:{text,from:{id:123,is_bot:false},chat:{id:123,type:'private'}}});
const callback=data=>({callback_query:{id:'callback',data,from:{id:123,is_bot:false},message:{message_id:9,chat:{id:123,type:'private'}}}});

test('command menu is populated even without a public Mini App URL',async()=>{
  const {bot,calls}=fixture();await bot.configureMenu();
  assert.deepEqual(calls[0].body.scope,{type:'all_private_chats'});
  assert.deepEqual(calls[0].body.commands.map(item=>item.command),['start','restart','activities','case','inventory','history','plans','help']);
  assert.equal(calls[0].body.commands.find(item=>item.command==='restart').description,'Перезапустить бота');
  assert.deepEqual(calls[1],{method:'setChatMenuButton',body:{menu_button:{type:'commands'}}});
});
test('start and restart show the same main menu',async()=>{
  const {bot,calls}=fixture();await bot.handle(message('/start'));
  const reply=calls.at(-1).body;
  assert.equal(reply.parse_mode,'HTML');
  assert.match(reply.text,/Смотрите Twitch и копите баллы за просмотр/);
  assert.match(reply.text,/Мини-приложение пока недоступно/);
  assert.deepEqual(reply.reply_markup.inline_keyboard.flat().map(button=>button.callback_data),['activity:case','activity:inventory','activity:history','activity:plans','help']);
  assert.equal(JSON.stringify(reply).includes('web_app'),false);
  await bot.handle(message('/restart'));
  assert.deepEqual(calls.at(-1).body,reply);
});
test('configured activities open their matching Mini App screens',async()=>{
  const {bot,calls}=fixture('https://mini.example/miniapp/');await bot.handle(message('/start@fixture_bot'));
  const buttons=calls.at(-1).body.reply_markup.inline_keyboard.flat().filter(button=>button.web_app);
  assert.deepEqual(buttons.map(button=>new URL(button.web_app.url).searchParams.get('screen')),['case','inventory','history','profile']);
  for(const command of ['case','inventory','history','plans']){
    await bot.handle(message('/'+command));
    assert.equal(calls.at(-1).body.reply_markup.inline_keyboard[0].length,1);
    assert.ok(calls.at(-1).body.reply_markup.inline_keyboard[0][0].web_app);
  }
});
test('activity callbacks acknowledge the click and never approve a login',async()=>{
  const {bot,service,calls}=fixture();service.approve=async()=>assert.fail('activity must not approve login');
  await bot.handle(callback('activity:inventory'));
  assert.equal(calls[0].method,'answerCallbackQuery');
  assert.match(calls[1].body.text,/<b>🎒 Инвентарь<\/b>/);
  assert.match(calls[1].body.text,/недоступно в Telegram/);
  assert.deepEqual(calls[1].body.reply_markup.inline_keyboard,[[{text:'🏠 Все разделы',callback_data:'activities'}]]);
  await bot.handle(callback('activity:plans'));
  assert.match(calls.at(-1).body.text,/• <b>Free<\/b>[^\n]+\n• <b>Авто<\/b>[^\n]+\n• <b>Буст<\/b>/);
});
test('successful subscription verification replaces login buttons with activities',async()=>{
  const {bot,calls}=fixture();await bot.handle(callback('verify:'+code));
  assert.deepEqual(calls.map(call=>call.method),['getChatMember','answerCallbackQuery','editMessageText']);
  const edited=calls.at(-1).body;
  assert.equal(edited.message_id,9);assert.match(edited.text,/Вход подтверждён/);
  assert.equal(edited.parse_mode,'HTML');
  assert.match(edited.text,/Вернитесь в расширение MoneyDrops/);
  assert.doesNotMatch(edited.text,/Мини-приложение|Смотрите Twitch/);
  assert.equal(calls[1].body.show_alert,false);
  assert.equal(edited.reply_markup.inline_keyboard[0][0].callback_data,'activity:case');
});
test('failed or expired verification preserves the login flow',async()=>{
  for(const subscribed of [true,false]){
    const {bot,service,calls}=fixture();bot.subscribed=async()=>subscribed;service.approve=async()=>false;
    await bot.handle(callback('verify:'+code));
    assert.deepEqual(calls.map(call=>call.method),['answerCallbackQuery']);
    assert.match(calls[0].body.text,subscribed?/Ссылка на вход устарела/:/Подписка пока не найдена/);
    assert.equal(calls[0].body.show_alert,true);
  }
});
test('pairing start still requires explicit subscription verification',async()=>{
  const {bot,service,calls}=fixture();service.claim=async(...args)=>{assert.deepEqual(args,[code,123,'Участник']);return true;};
  await bot.handle(message('/start '+code));
  assert.equal(calls.at(-1).body.reply_markup.inline_keyboard[1][0].callback_data,'verify:'+code);
  assert.match(calls.at(-1).body.text,/Вход в MoneyDrops Dev/);
  assert.match(calls.at(-1).body.text,/Подпишитесь на канал по кнопке ниже/);
  assert.match(calls.at(-1).body.text,/только если сами начали его в расширении/);
});
test('login lists all required channels and waits for every subscription',async()=>{
  const {bot,service,calls}=fixture('',requiredChannels);
  await bot.handle(message('/start '+code));
  const reply=calls[0].body;
  assert.match(reply.text,/Подпишитесь на все каналы/);
  assert.deepEqual(reply.reply_markup.inline_keyboard,[
    [{text:'📣 Канал MoneyDrops',url:'https://t.me/fixture'}],
    [{text:'📣 Новости',url:'https://t.me/+test_invite'}],
    [{text:'✅ Проверить и войти',callback_data:'verify:'+code}],
  ]);

  const call=bot.call;
  let membership={status:'restricted',is_member:false},approved=0;
  bot.call=async(method,body)=>{
    const result=await call(method,body);
    return method==='getChatMember'&&body.chat_id===requiredChannels[1].id?membership:result;
  };
  service.approve=async()=>{ approved++;return true; };
  const verify=callback('verify:'+code);
  await bot.handle(verify);
  assert.equal(approved,0);
  assert.match(calls.at(-1).body.text,/Подписка есть не на все каналы/);
  assert.deepEqual(calls.filter(call=>call.method==='getChatMember').map(call=>call.body.chat_id),requiredChannels.map(channel=>channel.id));
  membership={status:'restricted',is_member:true};
  await bot.handle(verify);
  assert.equal(approved,1);
  assert.equal(calls.at(-1).method,'editMessageText');
});
test('bot startup requires administrator access in every channel',async()=>{
  const {bot}=fixture('',requiredChannels);
  bot.config.botToken='test-fixture';
  bot.call=async(method,body)=>{
    if(method==='getWebhookInfo')return {url:''};
    if(method==='getMe')return {id:7,username:'fixture_bot'};
    if(method==='getChatMember')return {status:body.chat_id===requiredChannels[0].id?'administrator':'member'};
    assert.fail('Bot should stop before configuring the menu');
  };
  await bot.start();
  assert.equal(bot.status,'channel_admin_required');
});
test('leaving a required public or private channel revokes extension access',async()=>{
  const {bot,service}=fixture('',requiredChannels);
  const revoked=[];
  service.now=()=>100_000;
  service.revokeTelegramAccess=async(...args)=>revoked.push(args);
  const membership=(chat,status)=>({chat_member:{chat,date:91,new_chat_member:{status,user:{id:123}}}});
  await bot.handle(membership({id:-999,username:'unrelated'},'left'));
  await bot.handle(membership({id:-999,username:'fixture'},'member'));
  await bot.handle(membership({id:-999,username:'Fixture'},'left'));
  await bot.handle(membership({id:Number(requiredChannels[1].id)},'kicked'));
  assert.deepEqual(revoked,[[123,91_999],[123,91_999]]);
});
test('active subscription checks are shared and allow a temporary Telegram error',async()=>{
  const {bot,service,calls}=fixture('',requiredChannels);
  const revoked=[];
  bot.config.botToken='test-fixture';
  service.now=()=>12345;
  service.revokeTelegramAccess=async(...args)=>revoked.push(args);
  bot.call=async(method,body)=>{
    calls.push({method,body});
    if(body.chat_id===requiredChannels[1].id)throw new Error('Telegram unavailable');
    return {status:body.user_id===123?'member':'left'};
  };
  assert.deepEqual(await Promise.all([bot.checkActiveSubscription('123'),bot.checkActiveSubscription('123')]),[true,true]);
  assert.equal(calls.length,2);
  assert.deepEqual(revoked,[]);
  assert.equal(await bot.checkActiveSubscription('456'),false);
  assert.deepEqual(revoked,[['456',12345]]);
});
test('help works from the command menu and inline buttons; group callbacks are ignored',async()=>{
  const {bot,calls}=fixture();await bot.handle(message('/help'));assert.match(calls.at(-1).body.text,/откройте прямой эфир/);
  await bot.handle(callback('help'));assert.equal(calls.at(-2).method,'answerCallbackQuery');
  calls.length=0;const update=callback('activity:case');update.callback_query.message.chat.type='group';await bot.handle(update);assert.equal(calls.length,0);
});
