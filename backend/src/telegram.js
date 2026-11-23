const activities={
  case:{text:'🎁 Кейс недели',screen:'case',description:'Один кейс в неделю за баллы просмотра. Внутри — случайный тестовый предмет.'},
  inventory:{text:'🎒 Инвентарь',screen:'inventory',description:'Здесь хранятся ваши тестовые предметы. Их можно обменять обратно на баллы.'},
  history:{text:'📋 История',screen:'history',description:'Здесь можно посмотреть начисления за просмотр, открытия кейсов и обмены предметов.'},
  plans:{text:'⚡ Тарифы',screen:'profile',description:[
    '• <b>Free</b> · 100 баллов в час',
    '• <b>Буст</b> · 200 баллов в час',
    '',
    'Начисления начинаются автоматически на обоих тарифах.',
    '',
    '🧪 Оплата пока недоступна.',
  ].join('\n')}
};
const menuButton={text:'🏠 Все разделы',callback_data:'activities'};
const helpButton={text:'ℹ️ Как это работает',callback_data:'help'};
const openMiniAppLater='📱 Мини-приложение пока недоступно в Telegram.';
function isSubscribed(member) {
  switch (member?.status) {
    case 'creator': case 'administrator': case 'member': return true;
    case 'restricted': if(typeof member.is_member==='boolean')return member.is_member; break;
    case 'left': case 'kicked': return false;
    default: break;
  }
  throw new Error('Unknown Telegram membership status');
}
export class Telegram {
  constructor(config, service) {
    this.config=config; this.service=service; this.stopped=false; this.status=config.botToken?'starting':'not_configured';
    this.requiredChannels=config.requiredChannels ?? [{id:config.channelId,url:config.channelUrl,title:'Канал MoneyDrops'}];
    this.subscriptionChecks=new Map();
  }
  async call(method, body, timeout = 40_000) {
    let response;
    try { response=await fetch(`https://api.telegram.org/bot${this.config.botToken}/${method}`,{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(timeout) }); }
    catch { throw new Error('Telegram connection unavailable'); }
    const result=await response.json();
    if (!result.ok) throw new Error('Telegram API request failed');
    return result.result;
  }
  channelMembers(userId, timeout) {
    return this.requiredChannels.map(({id})=>this.call('getChatMember',{chat_id:id,user_id:userId},timeout));
  }
  async subscribed(userId, timeout) {
    const results=await Promise.allSettled(this.channelMembers(userId,timeout).map(request=>request.then(isSubscribed)));
    if(results.some(result=>result.status==='fulfilled'&&!result.value))return false;
    const failure=results.find(result=>result.status==='rejected');
    if(failure)throw failure.reason;
    return results.length>0;
  }
  async checkActiveSubscription(telegramId) {
    if(!this.config.botToken||!telegramId)return true;
    const key=String(telegramId);
    const cached=this.subscriptionChecks.get(key);
    if(cached&&cached.until>Date.now())return cached.result;
    if(this.subscriptionChecks.size>=5000)this.subscriptionChecks.delete(this.subscriptionChecks.keys().next().value);
    const entry={until:Infinity};
    const observedAt=this.service.now();
    entry.result=(async()=>{
      let subscribed;
      try {
        subscribed=await this.subscribed(Number(telegramId),3500);
      } catch {
        // A transport error is not proof of a missing subscription.
        entry.until=Date.now()+10_000;
        return true;
      }
      entry.until=Date.now()+60_000;
      if(!subscribed){
        try { await this.service.revokeTelegramAccess(telegramId,observedAt); }
        catch(error) { if(this.subscriptionChecks.get(key)===entry)this.subscriptionChecks.delete(key); throw error; }
      }
      return subscribed;
    })();
    this.subscriptionChecks.set(key,entry);
    return entry.result;
  }
  async handleMembership(update) {
    const {chat,new_chat_member:member}=update;
    const user=member?.user;
    if(!user?.id||user.is_bot||!this.requiredChannels.some(({id})=>String(id)===String(chat?.id)||String(id).toLowerCase()===`@${chat?.username?.toLowerCase()}`))return;
    this.subscriptionChecks.delete(String(user.id));
    if(isSubscribed(member))return;
    const now=this.service.now(),eventAt=Number.isInteger(update.date)?Math.min(now,update.date*1000+999):now;
    await this.service.revokeTelegramAccess(user.id,eventAt);
  }
  channelButtons() {
    return this.requiredChannels.map(({title,url})=>[{text:`📣 ${title}`,url}]);
  }
  sendFormatted(chatId,text,replyMarkup) {
    return this.call('sendMessage',{chat_id:chatId,parse_mode:'HTML',text,reply_markup:replyMarkup});
  }
  sendLoginRequest(chatId,code) {
    const name=this.config.environment==='production'?'MoneyDrops':'MoneyDrops Dev';
    const channels=this.requiredChannels.length===1?'на канал по кнопке ниже':'на все каналы по кнопкам ниже';
    return this.sendFormatted(chatId,
      `🔐 <b>Вход в ${name}</b>\n\nПодпишитесь ${channels}. Затем нажмите «Проверить и войти».\n\n<i>Подтверждайте вход, только если сами начали его в расширении.</i>`,
      {inline_keyboard:[...this.channelButtons(),[{text:'✅ Проверить и войти',callback_data:`verify:${code}`}]]});
  }
  async configureMenu(){
    await this.call('setMyCommands',{scope:{type:'all_private_chats'},commands:[
      {command:'start',description:'🏠 Главное меню'},
      {command:'restart',description:'Перезапустить бота'},
      {command:'activities',description:'📱 Все разделы MoneyDrops'},
      ...Object.entries(activities).map(([command,activity])=>({command,description:activity.text})),
      {command:'help',description:'ℹ️ Как начать копить баллы'}
    ]});
    await this.call('setChatMenuButton',{menu_button:{type:'commands'}});
  }
  activityButton(key){
    const activity=activities[key];
    if(!this.config.miniappUrl)return {text:activity.text,callback_data:`activity:${key}`};
    const url=new URL(this.config.miniappUrl);url.searchParams.set('screen',activity.screen);
    return {text:activity.text,web_app:{url:url.href}};
  }
  activityMarkup(selected){
    if(selected){
      const rows=this.config.miniappUrl?[[this.activityButton(selected)]]:[];
      return {inline_keyboard:[...rows,[menuButton]]};
    }
    return {inline_keyboard:[
      [this.activityButton('case'),this.activityButton('inventory')],
      [this.activityButton('history'),this.activityButton('plans')],
      [helpButton],
    ]};
  }
  activityText(selected){
    const activity=activities[selected];
    const intro=activity? `<b>${activity.text}</b>\n\n${activity.description}`
      : '👋 <b>MoneyDrops</b>\n\nСмотрите Twitch и копите баллы за просмотр.\n\n🧪 Баллы и предметы тестовые.';
    return this.config.miniappUrl?intro:`${intro}\n\n${openMiniAppLater}`;
  }
  showActivities(chatId,selected){
    return this.sendFormatted(chatId,this.activityText(selected),this.activityMarkup(selected));
  }
  showHelp(chatId){
    return this.sendFormatted(chatId,[
      'ℹ️ <b>Как начать копить баллы</b>',
      '',
      '1. Войдите через Telegram из расширения и подтвердите подписки в боте.',
      '2. Войдите в Twitch и откройте прямой эфир со звуком.',
      '3. Оставьте вкладку с эфиром активной. Начисления начнутся автоматически.',
      '',
      '🧪 Сейчас начисляются тестовые баллы.',
    ].join('\n'),{inline_keyboard:[...this.channelButtons(),[menuButton]]});
  }
  async handle(update) {
    if(update.chat_member)return this.handleMembership(update.chat_member);
    const message=update.message;
    if (message?.chat?.type==='private' && message.from && !message.from.is_bot) {
      const code=/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{24})$/.exec(message.text||'')?.[1];
      if (!code){
        const command=/^\/(\w+)(?:@\w+)?(?:\s|$)/.exec(message.text||'')?.[1];
        if(command==='help')return this.showHelp(message.chat.id);
        return this.showActivities(message.chat.id,Object.hasOwn(activities,command)?command:undefined);
      }
      const claimed=await this.service.claim(code,message.from.id,message.from.first_name||'Участник');
      if (!claimed) return this.sendFormatted(message.chat.id,'⌛ <b>Ссылка на вход устарела</b>\n\nОткройте расширение и снова нажмите «Войти через Telegram».');
      return this.sendLoginRequest(message.chat.id,code);
    }
    const callback=update.callback_query;
    if(!callback?.from||callback.from.is_bot||callback.message?.chat?.type!=='private')return;
    const activity=/^activity:(case|inventory|history|plans)$/.exec(callback.data||'')?.[1];
    if(activity||callback.data==='activities'||callback.data==='help'){
      await this.call('answerCallbackQuery',{callback_query_id:callback.id});
      return callback.data==='help'?this.showHelp(callback.message.chat.id):this.showActivities(callback.message.chat.id,activity);
    }
    const code=/^verify:([A-Za-z0-9_-]{24})$/.exec(callback?.data||'')?.[1];
    if (!code) return;
    let text,approved=false;
    try {
      if (!await this.subscribed(callback.from.id)) {
        text=this.requiredChannels.length===1
          ? '📣 Подписка пока не найдена. Подпишитесь на канал и проверьте ещё раз.'
          : '📣 Подписка есть не на все каналы. Проверьте каналы под сообщением и попробуйте ещё раз.';
      }
      else if (!await this.service.approve(code,callback.from.id)) text='⌛ Ссылка на вход устарела. Начните вход заново в расширении.';
      else {this.subscriptionChecks.delete(String(callback.from.id));text='✅ Вход подтверждён';approved=true;}
    } catch { text='⚠️ Не удалось проверить подписки. Попробуйте ещё раз через минуту.'; }
    await this.call('answerCallbackQuery',{callback_query_id:callback.id,text,show_alert:!approved});
    if(approved)await this.call('editMessageText',{
      chat_id:callback.message.chat.id,message_id:callback.message.message_id,parse_mode:'HTML',
      text:'✅ <b>Вход подтверждён</b>\n\nВернитесь в расширение MoneyDrops.',
      reply_markup:this.activityMarkup(),
    });
  }
  async start() {
    if (!this.config.botToken) return;
    try {
      const webhook=await this.call('getWebhookInfo',{});
      if (webhook.url) { this.status='webhook_conflict'; console.error('Telegram bot has a webhook; use a separate bot for this environment or remove it in BotFather/API.'); return; }
      const self=await this.call('getMe',{});
      if (self.username!==this.config.botUsername) { this.status='username_mismatch'; return; }
      const admins=await Promise.all(this.channelMembers(self.id));
      if (!admins.length || !admins.every(member=>['administrator','creator'].includes(member.status))) {
        this.status='channel_admin_required';
        return;
      }
      await this.configureMenu();
      this.status='ready';
    } catch { this.status='configuration_error'; console.error('Telegram configuration could not be verified. Check the local token and channel administrator status.'); return; }
    while (!this.stopped) {
      try {
        const offset=(await this.service.db.query('SELECT next_offset FROM bot_offsets WHERE id=1')).rows[0]?.next_offset||0;
        const updates=await this.call('getUpdates',{offset:Number(offset),timeout:25,allowed_updates:['message','callback_query','chat_member']});
        for (const update of updates) {
          try { await this.handle(update); } catch { console.error('Telegram update processing failed; no credentials logged.'); }
          await this.service.db.query('INSERT INTO bot_offsets(id,next_offset) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET next_offset=$1',[update.update_id+1]);
        }
      } catch { if (!this.stopped) await new Promise(r=>setTimeout(r,3000)); }
    }
  }
  stop() { this.stopped=true; }
}
