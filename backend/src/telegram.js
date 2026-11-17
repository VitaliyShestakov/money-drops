export class Telegram {
  constructor(config, service) { this.config=config; this.service=service; this.stopped=false; this.status=config.botToken?'starting':'not_configured'; }
  async call(method, body) {
    let response;
    try { response=await fetch(`https://api.telegram.org/bot${this.config.botToken}/${method}`,{ method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(40_000) }); }
    catch { throw new Error('Telegram connection unavailable'); }
    const result=await response.json();
    if (!result.ok) throw new Error('Telegram API request failed');
    return result.result;
  }
  async subscribed(userId) {
    const member=await this.call('getChatMember',{chat_id:this.config.channelId,user_id:userId});
    return ['member','administrator','creator'].includes(member.status) || member.status==='restricted' && member.is_member;
  }
  async handle(update) {
    const message=update.message;
    if (message?.chat?.type==='private' && message.from && !message.from.is_bot) {
      const code=/^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{24})$/.exec(message.text||'')?.[1];
      if (!code) return this.call('sendMessage',{chat_id:message.chat.id,text:'Money Drops: смотрите Twitch и YouTube, копите монеты и открывайте тестовые кейсы. Реальных предметов, платежей и денежных выплат нет. Для первого входа привяжите расширение через Telegram.',...(this.config.miniappUrl?{reply_markup:{inline_keyboard:[[{text:'Открыть Money Drops',web_app:{url:this.config.miniappUrl}}]]}}:{})});
      const claimed=await this.service.claim(code,message.from.id,message.from.first_name||'Участник');
      if (!claimed) return this.call('sendMessage',{chat_id:message.chat.id,text:'Ссылка истекла или уже используется. Начните вход заново в расширении.'});
      return this.call('sendMessage',{chat_id:message.chat.id,text:`Подтвердите вход в Money Drops${this.config.environment==='production'?'':' Dev'}. Подпишитесь на канал и нажмите «Проверить подписку и войти». Если вы не запускали вход в расширении, не подтверждайте его.`,reply_markup:{inline_keyboard:[[{text:'Открыть канал',url:this.config.channelUrl}],[{text:'Проверить подписку и войти',callback_data:`verify:${code}`}]]}});
    }
    const callback=update.callback_query;
    const code=/^verify:([A-Za-z0-9_-]{24})$/.exec(callback?.data||'')?.[1];
    if (!code || callback.from.is_bot) return;
    let text;
    try {
      if (!await this.subscribed(callback.from.id)) text='Подписка не найдена. Откройте канал и подпишитесь.';
      else if (!await this.service.approve(code,callback.from.id)) text='Ссылка истекла. Начните вход заново в расширении.';
      else text='Вход подтверждён. Вернитесь в расширение Money Drops.';
    } catch { text='Проверка временно недоступна. Убедитесь, что бот — администратор канала, и попробуйте ещё раз.'; }
    await this.call('answerCallbackQuery',{callback_query_id:callback.id,text,show_alert:true});
  }
  async start() {
    if (!this.config.botToken) return;
    try {
      const webhook=await this.call('getWebhookInfo',{});
      if (webhook.url) { this.status='webhook_conflict'; console.error('Telegram bot has a webhook; use a separate bot for this environment or remove it in BotFather/API.'); return; }
      const self=await this.call('getMe',{});
      if (self.username!==this.config.botUsername) { this.status='username_mismatch'; return; }
      const admin=await this.call('getChatMember',{chat_id:this.config.channelId,user_id:self.id});
      if (!['administrator','creator'].includes(admin.status)) { this.status='channel_admin_required'; return; }
      if(this.config.miniappUrl)await this.call('setChatMenuButton',{menu_button:{type:'web_app',text:'Money Drops',web_app:{url:this.config.miniappUrl}}});
      else await this.call('setChatMenuButton',{menu_button:{type:'commands'}});
      this.status='ready';
    } catch { this.status='configuration_error'; console.error('Telegram configuration could not be verified. Check the local token and channel administrator status.'); return; }
    while (!this.stopped) {
      try {
        const offset=(await this.service.db.query('SELECT next_offset FROM bot_offsets WHERE id=1')).rows[0]?.next_offset||0;
        const updates=await this.call('getUpdates',{offset:Number(offset),timeout:25,allowed_updates:['message','callback_query']});
        for (const update of updates) {
          try { await this.handle(update); } catch { console.error('Telegram update processing failed; no credentials logged.'); }
          await this.service.db.query('INSERT INTO bot_offsets(id,next_offset) VALUES(1,$1) ON CONFLICT(id) DO UPDATE SET next_offset=$1',[update.update_id+1]);
        }
      } catch { if (!this.stopped) await new Promise(r=>setTimeout(r,3000)); }
    }
  }
  stop() { this.stopped=true; }
}
