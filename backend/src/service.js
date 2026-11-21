import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
export const PLANS = {
  free: { name: 'Free', price: 0, multiplier: 1, automatic: false },
  auto: { name: 'Авто', price: 99, multiplier: 1, automatic: true },
  boost: { name: 'Буст', price: 299, multiplier: 2, automatic: true }
};
const hash = value => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function fail(status, message, publicCode) { throw Object.assign(new Error(message), { status, publicCode }); }
export function subscriptionRequired() {
  fail(401, 'Подписка на обязательный канал отсутствует. Подпишитесь в Telegram и войдите заново.', 'telegram_subscription_required');
}
export function sameSecret(a, b) {
  if (!a || !b) return false;
  return timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)));
}
const planFor = (user, now) => Number(user.plan_until) > now ? PLANS[user.plan] : PLANS.free;
const numeric = value => Number(value || 0);
export function eligibleSample(sample) {
  if (sample?.platform !== 'Twitch' || sample.twitchAuthenticated !== true || sample.live !== true || !twitchChannel(sample.contentKey)) return false;
  return sample.playing === true && sample.visible === true && sample.focused === true && sample.audible === true && sample.seeking === false && Number.isFinite(sample.position) && sample.position >= 0;
}
const reservedChannels=new Set(['directory','videos','settings','downloads','subscriptions','inventory','search','wallet']);
export function twitchChannel(value) {
  const match=typeof value==='string' && /^\/([a-z0-9_]{3,25})\/?$/i.exec(value);
  const channel=match?.[1].toLowerCase()||'';
  return reservedChannels.has(channel)?'':channel;
}
export function bonusChannelInput(input) {
  let channel=typeof input.channel==='string'?input.channel.trim():'';
  if(channel.includes('://')){
    let url;try{url=new URL(channel);}catch{fail(400,'Укажите Twitch-канал или ссылку на него.');}
    if(url.protocol!=='https:'||!['www.twitch.tv','twitch.tv'].includes(url.hostname)||url.username||url.password||url.port)fail(400,'Нужна ссылка на Twitch-канал.');
    channel=twitchChannel(url.pathname);
  }else channel=twitchChannel('/'+channel);
  if(!channel)fail(400,'Некорректное имя Twitch-канала.');
  const name=typeof input.displayName==='string'?input.displayName.trim():channel;
  if(!name||name.length>80||/[\u0000-\u001f]/.test(name))fail(400,'Название канала: от 1 до 80 символов.');
  const multiplier=input.multiplier,milli=Math.round(multiplier*1000);
  if(!Number.isFinite(multiplier)||milli<1010||milli>5000||milli%10!==0||Math.abs(multiplier*1000-milli)>1e-6)fail(400,'Коэффициент: от 1,01 до 5 с шагом 0,01.');
  if(typeof input.enabled!=='boolean')fail(400,'Укажите, включён ли повышенный тариф.');
  return {channel,name,milli,enabled:input.enabled};
}
const bonusView=row=>row?{channel:row.channel,displayName:row.display_name,multiplier:Number(row.multiplier_milli)/1000,enabled:row.enabled,platform:'Twitch',url:'https://www.twitch.tv/'+row.channel}:null;
function monthAt(now) {
  const date = new Date(now), year = date.getUTCFullYear(), month = date.getUTCMonth();
  return { id: `${year}-${String(month+1).padStart(2,'0')}`, start: Date.UTC(year, month, 1), end: Date.UTC(year, month+1, 1) };
}
export class Service {
  constructor(db, config, clock = Date.now) { this.db = db; this.config = config; this.now = clock; }
  async period(c, now) {
    const period = monthAt(now);
    await c.query('INSERT INTO reward_periods(id,starts_at,ends_at,budget_micro) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING', [period.id,period.start,period.end,this.config.monthlyMicro]);
    return (await c.query('SELECT * FROM reward_periods WHERE id=$1 FOR UPDATE', [period.id])).rows[0];
  }
  async settle(c, now = this.now()) {
    await c.query('INSERT INTO reward_clock(id,last_at,rate_micro) VALUES(1,$1,$2) ON CONFLICT DO NOTHING', [now,this.config.baseRateMicro]);
    const clock = (await c.query('SELECT * FROM reward_clock WHERE id=1 FOR UPDATE')).rows[0];
    const delta = Math.max(0, now - numeric(clock.last_at));
    if (delta < 1000) return numeric(clock.rate_micro);
    const period = await this.period(c, now);
    const rows = (await c.query(`SELECT s.*,u.plan,u.plan_until FROM watch_sessions s JOIN users u ON u.id=s.user_id WHERE s.active FOR UPDATE OF s`)).rows;
    let weightedMs = 0;
    for (const row of rows) {
      row.effectivePlan = planFor(row, now);
      row.pending = numeric(row.pending_ms);
      weightedMs += numeric(row.pending_weighted_ms);
    }
    // Unused time budget is not banked: a burst cannot spend a month of rewards.
    let available = Math.min(numeric(period.budget_micro)-numeric(period.allocated_micro), Math.floor(numeric(period.budget_micro) * Math.min(delta, this.config.sessionTtlMs) / (numeric(period.ends_at)-numeric(period.starts_at))));
    const rate = weightedMs ? Math.min(this.config.baseRateMicro, Math.floor(available * 3_600_000 / weightedMs)) : this.config.baseRateMicro;
    let total = 0;
    for (const row of rows) {
      const numerator = numeric(row.pending_weighted_ms) * rate + numeric(row.carry);
      const earned = Math.min(available, Math.floor(numerator / 3_600_000));
      available -= earned; total += earned;
      const expired = row.plan !== 'free' && numeric(row.plan_until) <= now;
      await c.query(`UPDATE watch_sessions SET pending_ms=0, pending_weighted_ms=0, elapsed_ms=elapsed_ms+$2, earned_micro=earned_micro+$3, carry=$4,
        eligible=CASE WHEN $5 THEN false ELSE eligible END, reason=CASE WHEN $5 THEN 'offline' ELSE reason END,
        active=CASE WHEN $6 OR $7 THEN false ELSE active END WHERE id=$1`,
        [row.id,row.pending,earned,numerator % 3_600_000,now-numeric(row.last_heartbeat)>this.config.sessionTtlMs,expired,now-Math.max(numeric(row.last_heartbeat),numeric(row.created_at))>60_000]);
      if (earned) {
        await c.query('UPDATE users SET balance_micro=balance_micro+$2 WHERE id=$1', [row.user_id,earned]);
        await c.query(`INSERT INTO ledger(id,user_id,type,amount_micro,session_id,period_id,platform,created_at) VALUES($1,$2,'earning',$3,$4,$5,$6,$7)`, [randomUUID(),row.user_id,earned,row.id,period.id,row.platform,now]);
      }
    }
    await c.query('UPDATE reward_periods SET allocated_micro=allocated_micro+$2 WHERE id=$1', [period.id,total]);
    await c.query('UPDATE reward_clock SET last_at=$1,rate_micro=$2 WHERE id=1', [now,rate]);
    await c.query("UPDATE users SET plan='free',plan_until=0 WHERE plan<>'free' AND plan_until<=$1", [now]);
    return rate;
  }
  async auth(bearer) {
    if (typeof bearer !== 'string' || bearer.length > 128) fail(401,'Войдите через Telegram.');
    const row = (await this.db.query(`SELECT s.*,u.telegram_id FROM auth_sessions s JOIN users u ON u.id=s.user_id
      WHERE s.token_hash=$1 AND s.expires_at>$2`, [hash(bearer),this.now()])).rows[0];
    if (!row) fail(401,'Сессия истекла. Войдите снова.');
    if (row.revoked_at != null) subscriptionRequired();
    return row;
  }
  async revokeTelegramAccess(telegramId, observedAt = this.now()) {
    await this.db.transaction(async c => {
      const revoked = await c.query(`UPDATE auth_sessions s SET revoked_at=$2 FROM users u
        WHERE u.telegram_id=$1 AND s.user_id=u.id AND s.scope='extension'
          AND s.revoked_at IS NULL AND s.issued_at<=$2 RETURNING s.user_id`, [telegramId,observedAt]);
      await c.query(`UPDATE auth_challenges SET consumed=true
        WHERE telegram_id=$1 AND approved AND NOT consumed AND approved_at<=$2`, [telegramId,observedAt]);
      if (!revoked.rowCount) return;
      const {user_id}=revoked.rows[0],now=this.now();
      await this.settle(c,now);
      await c.query(`UPDATE watch_sessions w SET active=false,eligible=false,reason='stopped',stopped_at=GREATEST(created_at,$2::bigint)
        WHERE w.user_id=$1 AND w.active AND NOT EXISTS (
          SELECT 1 FROM auth_sessions s WHERE s.user_id=w.user_id AND s.installation_id=w.installation_id
            AND s.scope='extension' AND s.revoked_at IS NULL AND s.expires_at>$2
        )`, [user_id,now]);
    });
  }
  async requireActiveSession(c, auth) {
    const current = (await c.query('SELECT revoked_at FROM auth_sessions WHERE token_hash=$1 AND expires_at>$2',[auth.token_hash,this.now()])).rows[0];
    if (current?.revoked_at != null) subscriptionRequired();
    if (!current) fail(401,'Сессия истекла. Войдите снова.');
  }
  async createChallenge(installationId) {
    if (!uuid(installationId)) fail(400,'Некорректный идентификатор установки.');
    const id = randomUUID(), code = randomBytes(18).toString('base64url'), pollToken = token();
    const now = this.now();
    await this.db.query('DELETE FROM auth_challenges WHERE expires_at<$1', [now]);
    await this.db.query('INSERT INTO auth_challenges(id,code_hash,poll_hash,installation_id,expires_at) VALUES($1,$2,$3,$4,$5)', [id,hash(code),hash(pollToken),installationId,now+this.config.authTtlMs]);
    return { id, pollToken, expiresAt: now+this.config.authTtlMs, botUrl: `https://t.me/${this.config.botUsername}?start=${code}` };
  }
  async claim(code, telegramId, displayName) {
    return this.db.transaction(async c => {
      const row = (await c.query('SELECT * FROM auth_challenges WHERE code_hash=$1 AND expires_at>$2 AND NOT consumed FOR UPDATE',[hash(code),this.now()])).rows[0];
      if (!row || row.telegram_id && String(row.telegram_id)!==String(telegramId)) return false;
      await c.query('UPDATE auth_challenges SET telegram_id=$2,display_name=$3 WHERE id=$1',[row.id,String(telegramId),displayName.slice(0,80)]);
      return true;
    });
  }
  async approve(code, telegramId) {
    const r = await this.db.query('UPDATE auth_challenges SET approved=true,approved_at=$3 WHERE code_hash=$1 AND telegram_id=$2 AND expires_at>$3 AND NOT consumed RETURNING id',[hash(code),String(telegramId),this.now()]);
    return r.rowCount > 0;
  }
  async issue(c, telegramId, name, installationId, approvedAt) {
    const now = this.now(), authToken = token();
    const user = (await c.query(`INSERT INTO users(id,telegram_id,display_name,created_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(telegram_id) DO UPDATE SET display_name=EXCLUDED.display_name RETURNING id`,[randomUUID(),String(telegramId),name,now])).rows[0];
    await c.query('INSERT INTO auth_sessions(token_hash,user_id,installation_id,expires_at,issued_at) VALUES($1,$2,$3,$4,$5)',[hash(authToken),user.id,installationId,now+30*86_400_000,approvedAt??now]);
    return { token: authToken, userId: user.id };
  }
  async poll(id, pollToken) {
    if (!uuid(id) || typeof pollToken !== 'string') fail(400,'Некорректный запрос входа.');
    return this.db.transaction(async c => {
      const row = (await c.query('SELECT * FROM auth_challenges WHERE id=$1 AND poll_hash=$2 FOR UPDATE',[id,hash(pollToken)])).rows[0];
      if (!row || numeric(row.expires_at)<=this.now() || row.consumed) fail(410,'Ссылка входа истекла. Начните заново.');
      if (!row.approved) return { status: row.telegram_id ? 'channel' : 'pending' };
      // A delayed poll inherits the approval time for membership revocation.
      const issued = await this.issue(c,row.telegram_id,row.display_name,row.installation_id,numeric(row.approved_at));
      await c.query('UPDATE auth_challenges SET consumed=true WHERE id=$1',[id]);
      return { status: 'ready', ...issued };
    });
  }
  async devLogin(installationId, telegramId = '900000001') {
    if (!uuid(installationId) || !/^\d{1,15}$/.test(String(telegramId))) fail(400,'Некорректный dev-пользователь.');
    return this.db.transaction(c=>this.issue(c,telegramId,'Dev tester',installationId));
  }
  async bonusChannel(c,channel) {
    if(!channel)return null;
    return (await c.query('SELECT * FROM bonus_channels WHERE channel=$1 AND enabled',[channel])).rows[0]||null;
  }
  async channels(includeDisabled=false) {
    const channels=(await this.db.query('SELECT * FROM bonus_channels'+(includeDisabled?'':' WHERE enabled')+' ORDER BY multiplier_milli DESC,lower(display_name),channel')).rows;
    const clock=(await this.db.query('SELECT rate_micro FROM reward_clock WHERE id=1')).rows[0];
    return {channels:channels.map(bonusView),baseRateMicro:clock?numeric(clock.rate_micro):this.config.baseRateMicro,money:'test_only'};
  }
  async saveChannel(input) {
    const value=bonusChannelInput(input);
    return this.db.transaction(async c=>{
      const now=this.now();await this.settle(c,now);
      const previous=(await c.query('SELECT multiplier_milli,enabled FROM bonus_channels WHERE channel=$1',[value.channel])).rows[0];
      const previousWeight=previous?.enabled?previous.multiplier_milli:1000,newWeight=value.enabled?value.milli:1000;
      const row=(await c.query(`INSERT INTO bonus_channels(channel,display_name,multiplier_milli,enabled,updated_at) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(channel) DO UPDATE SET display_name=EXCLUDED.display_name,multiplier_milli=EXCLUDED.multiplier_milli,enabled=EXCLUDED.enabled,updated_at=EXCLUDED.updated_at RETURNING *`,[value.channel,value.name,value.milli,value.enabled,now])).rows[0];
      // Preserve captured weighted time; the next interval starts with the new coefficient.
      if(previousWeight!==newWeight)await c.query("UPDATE watch_sessions SET last_position=NULL,last_heartbeat=$2,eligible=false,reason='waiting' WHERE active AND platform='Twitch' AND channel_key=$1",[value.channel,now]);
      return bonusView(row);
    });
  }
  async snapshot(auth) {
    return this.db.transaction(async c => {
      const now = this.now(), rate = await this.settle(c,now);
      const user = (await c.query('SELECT * FROM users WHERE id=$1',[auth.user_id])).rows[0];
      const session = (await c.query('SELECT * FROM watch_sessions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1',[auth.user_id])).rows[0];
      const history = (await c.query(`SELECT * FROM ledger WHERE user_id=$1 ORDER BY created_at DESC LIMIT 60`,[auth.user_id])).rows;
      const withdrawals = (await c.query('SELECT * FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10',[auth.user_id])).rows;
      const todayStart = Date.parse(new Date(now+3*3_600_000).toISOString().slice(0,10)+'T00:00:00Z')-3*3_600_000;
      const today = numeric((await c.query("SELECT COALESCE(SUM(amount_micro),0) n FROM ledger WHERE user_id=$1 AND type='earning' AND created_at >=$2",[auth.user_id,todayStart])).rows[0].n);
      const totalEarned = numeric((await c.query("SELECT COALESCE(SUM(amount_micro),0) n FROM ledger WHERE user_id=$1 AND type='earning'",[auth.user_id])).rows[0].n);
      const plan = planFor(user,now), own = session?.installation_id===auth.installation_id;
      const bonus=await this.bonusChannel(c,session?.channel_key),channelMultiplier=bonus?Number(bonus.multiplier_milli)/1000:1;
      return {
        version:1,auth:'ready',channelSubscribed:true,profile:{name:user.display_name},plan:plan===PLANS.free?'free':user.plan,planUntil:numeric(user.plan_until),autoStart:user.auto_start,
        balanceMicro:numeric(user.balance_micro),reservedMicro:numeric(user.reserved_micro),todayMicro:today,totalEarnedMicro:totalEarned,
        sessionId:session?.id||null,lastSeq:session?.last_seq||0,running:!!(own&&session.active&&session.eligible&&session.reason==='playing'&&now-numeric(session.last_heartbeat)<=this.config.sessionTtlMs),
        armed:!!(own&&session.active),otherInstallation:!!(session?.active&&!own),reason:session?.reason||'waiting',
        elapsedMs:numeric(session?.elapsed_ms),sessionEarnedMicro:numeric(session?.earned_micro),carry:0,
        serverBaseRateMicro:rate,planMultiplier:plan.multiplier,channelMultiplier,rewardMultiplier:plan.multiplier*channelMultiplier,bonusChannel:bonusView(bonus),
        serverRateMicro:Math.floor(rate*plan.multiplier*(bonus?Number(bonus.multiplier_milli):1000)/1000),settledAt:now,projectionUntil:now,
        scenario:'twitch',
        history:history.map(r=>({id:r.id,type:r.type,platform:r.platform,amountMicro:numeric(r.amount_micro),at:numeric(r.created_at),status:withdrawals.find(w=>w.id===r.id)?.status})),
        withdrawals:withdrawals.map(w=>({id:w.id,amountMicro:numeric(w.amount_micro),wallet:'•••• '+w.wallet.slice(-4),at:numeric(w.created_at),status:w.status}))
      };
    });
  }
  async start(auth) {
    return this.db.transaction(async c => {
      await this.requireActiveSession(c,auth);
      const existing = (await c.query('SELECT * FROM watch_sessions WHERE user_id=$1 AND active',[auth.user_id])).rows[0];
      if (existing) {
        if (existing.installation_id!==auth.installation_id) fail(409,'Сессия уже запущена на другом устройстве.');
        return { id:existing.id };
      }
      const id=randomUUID();
      await c.query('INSERT INTO watch_sessions(id,user_id,installation_id,created_at) VALUES($1,$2,$3,$4)',[id,auth.user_id,auth.installation_id,this.now()]);
      return { id };
    });
  }
  async stop(auth, sessionId = null) {
    if (sessionId !== null && !uuid(sessionId)) fail(400,'Некорректная сессия.');
    await this.db.transaction(async c=>{
      // Coin heartbeats commit earnings in their own transaction. Stop only closes the session.
      if (!this.coins) await this.settle(c);
      const stopped = await c.query(`UPDATE watch_sessions SET active=false,eligible=false,pending_ms=0,pending_weighted_ms=0,reason='stopped',
        stopped_at=GREATEST(created_at,$3::bigint)
        WHERE user_id=$1 AND installation_id=$2 AND active AND ($4::uuid IS NULL OR id=$4)`,[auth.user_id,auth.installation_id,this.now(),sessionId]);
      if (sessionId === null || stopped.rowCount) await c.query('UPDATE users SET auto_start=false WHERE id=$1',[auth.user_id]);
    });
  }
  async heartbeat(auth, input) {
    if (!uuid(input.id) || !Number.isSafeInteger(input.seq) || input.seq<1 || input.seq>2_000_000_000) fail(400,'Некорректный сигнал сессии.');
    return this.db.transaction(async c=>{
      const now=this.now();
      const row=(await c.query('SELECT * FROM watch_sessions WHERE id=$1 AND user_id=$2 AND installation_id=$3 AND active FOR UPDATE',[input.id,auth.user_id,auth.installation_id])).rows[0];
      if (!row) fail(409,'Сессия просмотра завершена.');
      if (input.seq<=row.last_seq) return { duplicate:true };
      const sample=input.sample, elapsed=now-numeric(row.last_heartbeat);
      const valid=eligibleSample(sample);
      const progress=valid && row.platform==='Twitch' && row.last_position!==null && sample.contentKey===row.content_key && sample.position>row.last_position && sample.position-row.last_position<=elapsed/1000*3+2;
      const continuous=valid && row.eligible && elapsed>0 && elapsed<=this.config.sessionTtlMs && progress;
      const user=(await c.query('SELECT plan,plan_until FROM users WHERE id=$1',[auth.user_id])).rows[0];
      const channel=sample?.platform==='Twitch'?twitchChannel(sample.contentKey):'';
      const bonus=await this.bonusChannel(c,channel);
      const weighted=(continuous?elapsed*planFor(user,now).multiplier*(bonus?Number(bonus.multiplier_milli):1000):0)+numeric(row.weight_remainder);
      const weightedMs=Math.floor(weighted/1000),remainder=weighted%1000;
      const reason=!sample?.contentKey?'hidden':sample.twitchAuthenticated!==true?'twitch_auth_required':sample.live!==true||!channel?'not_live':!sample.playing?'paused':!sample?.visible?'hidden':!sample?.focused?'hidden':!sample?.audible?'muted':!progress?'waiting':'playing';
      await c.query(`UPDATE watch_sessions SET last_seq=$2,last_heartbeat=$3,last_position=$4,content_key=$5,platform=$6,eligible=$7,reason=$8,pending_ms=pending_ms+$9,pending_weighted_ms=pending_weighted_ms+$10,weight_remainder=$11,channel_key=$12 WHERE id=$1`,
        [row.id,input.seq,now,valid?sample.position:null,valid?sample.contentKey:'',valid?sample.platform:row.platform,valid,reason,continuous?elapsed:0,weightedMs,remainder,channel]);
      await this.settle(c,now);
      return { accepted:true,eligible:valid&&progress };
    });
  }
  async setAuto(auth, value) {
    if (typeof value!=='boolean') fail(400,'Некорректная настройка.');
    const user=(await this.db.query('SELECT * FROM users WHERE id=$1',[auth.user_id])).rows[0];
    if (value&&!planFor(user,this.now()).automatic) fail(403,'Автозапуск доступен с подпиской.');
    await this.db.query('UPDATE users SET auto_start=$2 WHERE id=$1',[auth.user_id,value]);
  }
  async grantPlan(userId, plan) {
    if (!uuid(userId)||!PLANS[plan]) fail(400,'Некорректный тариф.');
    await this.db.transaction(async c=>{
      await this.settle(c);
      await c.query('UPDATE users SET plan=$2,plan_until=$3,auto_start=$4 WHERE id=$1',[userId,plan,plan==='free'?0:this.now()+30*86_400_000,plan!=='free']);
      await c.query("UPDATE watch_sessions SET last_heartbeat=$2,last_position=NULL,eligible=false,reason='waiting' WHERE user_id=$1 AND active",[userId,this.now()]);
    });
  }
  async withdraw(auth, wallet, requestKey) {
    if (!/^4100\d{7,16}$/.test(wallet||'') || !uuid(requestKey)) fail(400,'Укажите корректный кошелёк ЮMoney.');
    return this.db.transaction(async c=>{
      const existing=(await c.query('SELECT id FROM withdrawals WHERE user_id=$1 AND request_key=$2',[auth.user_id,requestKey])).rows[0];
      if (existing) return existing;
      await this.settle(c);
      const user=(await c.query('SELECT * FROM users WHERE id=$1 FOR UPDATE',[auth.user_id])).rows[0];
      if (numeric(user.balance_micro)<10_000_000) fail(400,'Минимальная сумма вывода — 10 тестовых ₽.');
      const recent=(await c.query('SELECT id FROM withdrawals WHERE user_id=$1 AND created_at>$2',[auth.user_id,this.now()-30*86_400_000])).rows;
      if (recent.length) fail(409,'Заявку можно создать один раз за 30 дней.');
      const id=randomUUID(), amount=numeric(user.balance_micro);
      await c.query('INSERT INTO withdrawals(id,user_id,request_key,amount_micro,wallet,created_at) VALUES($1,$2,$3,$4,$5,$6)',[id,auth.user_id,requestKey,amount,wallet,this.now()]);
      await c.query('UPDATE users SET balance_micro=0,reserved_micro=reserved_micro+$2 WHERE id=$1',[auth.user_id,amount]);
      await c.query("INSERT INTO ledger(id,user_id,type,amount_micro,created_at) VALUES($1,$2,'withdrawal',$3,$4)",[id,auth.user_id,amount,this.now()]);
      return { id };
    });
  }
  async resolveWithdrawal(id, status) {
    if (!uuid(id)||!['test_paid','rejected'].includes(status)) fail(400,'Некорректный статус.');
    await this.db.transaction(async c=>{
      const w=(await c.query('SELECT * FROM withdrawals WHERE id=$1 FOR UPDATE',[id])).rows[0];
      if (!w) fail(404,'Заявка не найдена.');
      if (w.status!=='pending') return;
      await c.query('UPDATE withdrawals SET status=$2 WHERE id=$1',[id,status]);
      await c.query('UPDATE users SET reserved_micro=reserved_micro-$2,balance_micro=balance_micro+$3 WHERE id=$1',[w.user_id,w.amount_micro,status==='rejected'?w.amount_micro:0]);
    });
  }
}
