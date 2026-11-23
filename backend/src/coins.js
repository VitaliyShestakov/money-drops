import { createHash, createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { Service, PLANS, planFor, fail, uuid } from './service.js';
export const COIN=1_000_000, BASE_COIN_RATE=100*COIN;
const num=value=>Number(value||0), hash=value=>createHash('sha256').update(value).digest('hex');
const sessionView = row => ({ id: row.id, startedAt: num(row.created_at), endedAt: row.active ? null : num(row.stopped_at || row.last_heartbeat || row.created_at), active: row.active, elapsedMs: num(row.elapsed_ms), earnedMicro: num(row.earned_micro), channel: row.channel_key || '', rateMicro: row.elapsed_ms > 0 ? Math.round((num(row.earned_micro) * 3_600_000 + num(row.carry)) / (num(row.elapsed_ms) * 10_000)) * 10_000 : null });
const historySort = new Map([['recent', 'created_at'], ['rate', 'average_rate'], ['earned', 'earned_micro'], ['duration', 'elapsed_ms']]);
export function weekAt(now){
  const local=new Date(now+3*3_600_000),day=(local.getUTCDay()+6)%7;
  const midnight=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-3*3_600_000;
  const start=midnight-day*86_400_000;
  return {id:new Date(start+3*3_600_000).toISOString().slice(0,10),start,end:start+7*86_400_000};
}
export function telegramIdentity(raw,token,now=Date.now()){
  if(!token||typeof raw!=='string'||raw.length>8192)fail(401,'Откройте приложение через Telegram.');
  const params=new URLSearchParams(raw),keys=[...params.keys()];
  if(new Set(keys).size!==keys.length)fail(401,'Некорректная подпись Telegram.');
  const actual=params.get('hash')||'';
  const secret=createHmac('sha256','WebAppData').update(token).digest();
  const check=[...params.entries()].filter(([key])=>key!=='hash').sort(([a],[b])=>a<b?-1:a>b?1:0).map(([key,value])=>key+'='+value).join('\n');
  const expected=createHmac('sha256',secret).update(check).digest('hex');
  if(!/^[a-f0-9]{64}$/.test(actual)||!timingSafeEqual(Buffer.from(actual),Buffer.from(expected)))fail(401,'Некорректная подпись Telegram.');
  const date=Number(params.get('auth_date'))*1000;
  if(!Number.isFinite(date)||date<=0||now-date>300_000||date-now>30_000)fail(401,'Вход устарел. Откройте приложение заново.');
  let user;try{user=JSON.parse(params.get('user'));}catch{fail(401,'Некорректный пользователь Telegram.');}
  if(!Number.isSafeInteger(user?.id)||user.id<=0)fail(401,'Некорректный пользователь Telegram.');
  return String(user.id);
}
const DEFAULT_GROUPS=[
  {name:'Training Alloy · тестовый предмет',rarity:'common',count:20,costCents:25,exchangeCoins:100},
  {name:'Neon Circuit · тестовый предмет',rarity:'uncommon',count:20,costCents:100,exchangeCoins:300},
  {name:'Violet Strike · тестовый предмет',rarity:'rare',count:10,costCents:250,exchangeCoins:700}
];
const openingView=row=>({id:row.id,requestKey:row.request_key,period:row.period_id,name:row.name,rarity:row.rarity,state:row.state,priceMicro:num(row.price_micro),exchangeMicro:num(row.exchange_micro),createdAt:num(row.created_at),exchangedAt:num(row.exchanged_at),testOnly:true});
async function caseLimitUsed(c,userId,periodId){
  return (await c.query('SELECT 1 FROM case_openings WHERE user_id=$1 AND period_id=$2 AND quota_reset_at IS NULL',[userId,periodId])).rowCount>0;
}
export class CoinsService extends Service{
  constructor(...args){super(...args);this.coins=true;}
  async auth(bearer,scope='extension'){
    const auth=await super.auth(bearer);
    if(auth.scope!==scope)fail(403,'Этот ключ не подходит для данного приложения.');
    return auth;
  }
  async settle(c,now=this.now()){
    const rows=(await c.query('SELECT * FROM watch_sessions WHERE active AND economy_version=1 AND (pending_ms>0 OR pending_weighted_ms>0 OR (eligible AND last_heartbeat<$1) OR GREATEST(last_heartbeat,created_at)<$2) FOR UPDATE',[now-this.config.sessionTtlMs,now-60_000])).rows;
    for(const row of rows){
      const numerator=num(row.pending_weighted_ms)*BASE_COIN_RATE+num(row.carry),earned=Math.floor(numerator/3_600_000);
      const stale=now-num(row.last_heartbeat)>this.config.sessionTtlMs;
      await c.query(`UPDATE watch_sessions SET pending_ms=0,pending_weighted_ms=0,elapsed_ms=elapsed_ms+$2,earned_micro=earned_micro+$3,carry=$4,
        eligible=CASE WHEN $5 THEN false ELSE eligible END,reason=CASE WHEN $5 THEN 'offline' ELSE reason END,
        active=CASE WHEN $6 THEN false ELSE active END,
        stopped_at=CASE WHEN $6 THEN GREATEST(last_heartbeat,created_at) ELSE stopped_at END
        WHERE id=$1`,[row.id,num(row.pending_ms),earned,numerator%3_600_000,stale,now-Math.max(num(row.last_heartbeat),num(row.created_at))>60_000]);
      if(earned){
        await c.query('INSERT INTO coin_accounts(user_id,balance_micro) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET balance_micro=coin_accounts.balance_micro+EXCLUDED.balance_micro',[row.user_id,earned]);
        await c.query("INSERT INTO coin_ledger(id,user_id,type,amount_micro,reference_id,created_at) VALUES($1,$2,'earning',$3,$4,$5)",[randomUUID(),row.user_id,earned,row.id,now]);
      }
    }
    await c.query("UPDATE users SET plan='free',plan_until=0 WHERE plan<>'free' AND plan_until<=$1",[now]);
    return BASE_COIN_RATE;
  }
  async channels(includeDisabled=false){const result=await super.channels(includeDisabled);return {...result,baseRateMicro:BASE_COIN_RATE,currency:'WATCH_COIN'};}
  async sessionHistory(auth, params) {
    const order = historySort.get(params.get('sort')) ?? 'created_at';
    const query = (params.get('q') ?? '').trim().replace(/^@/, '').toLowerCase().slice(0, 80);
    const dayStart = Number(params.get('from')), dayEnd = Number(params.get('to'));
    const hasDay = params.has('from') || params.has('to');
    const rate = params.get('rate') ?? 'all';
    const after = params.get('after');
    const [afterValue, afterId] = after?.split(':') ?? [];
    if (hasDay && (!params.has('from') || !params.has('to') || !Number.isSafeInteger(dayStart) || !Number.isSafeInteger(dayEnd) || dayEnd <= dayStart)) fail(400, 'Некорректная дата.');
    if (!['all', 'base', 'boosted'].includes(rate)) fail(400, 'Некорректный фильтр ставки.');
    if (after !== null && (!/^\d+:[\da-f-]+$/i.test(after) || !Number.isSafeInteger(Number(afterValue)) || !uuid(afterId))) fail(400, 'Некорректная страница истории.');
    const pageSize = 30;
    const { rows } = await this.db.query(`WITH sessions AS (
      SELECT *, CASE WHEN elapsed_ms > 0 THEN ROUND((earned_micro::numeric * 3600000 + carry) / (elapsed_ms::numeric * 10000)) * 10000 ELSE 0 END AS average_rate
      FROM watch_sessions WHERE user_id=$1 AND economy_version=1 AND platform='Twitch' AND NOT active
        AND ($2='' OR strpos(lower(channel_key), $2)>0)
        AND ($3::bigint IS NULL OR (created_at >= $3 AND created_at < $4::bigint))
    ) SELECT *, ${order} AS sort_value FROM sessions
    WHERE ($5='all' OR (elapsed_ms>0 AND CASE WHEN $5='base' THEN average_rate <= $6::numeric ELSE average_rate > $6::numeric END))
      AND ($7::numeric IS NULL OR (${order}, id) < ($7, $8::uuid))
    ORDER BY ${order} DESC, id DESC LIMIT $9`, [auth.user_id, query, hasDay ? dayStart : null, hasDay ? dayEnd : null, rate, BASE_COIN_RATE, afterValue ?? null, afterId ?? null, pageSize + 1]);
    const page = rows.slice(0, pageSize), last = page.at(-1);
    return { sessions: page.map(sessionView), nextCursor: rows.length > pageSize ? `${last.sort_value}:${last.id}` : null };
  }
  async snapshot(auth){
    return this.db.transaction(c=>this.accountSnapshot(c,auth));
  }
  async accountSnapshot(c,auth){
      const now=this.now();await this.settle(c,now);
      const user=(await c.query('SELECT * FROM users WHERE id=$1',[auth.user_id])).rows[0];
      const sessions=(await c.query("SELECT * FROM watch_sessions WHERE user_id=$1 AND economy_version=1 AND platform='Twitch' ORDER BY created_at DESC,active DESC,id DESC LIMIT 100",[auth.user_id])).rows;
      const [session]=sessions;
      const sessionEvents=sessions.flatMap(row=>{
        const started={kind:'started',at:num(row.created_at)};
        return row.stopped_at ? [{kind:'stopped',at:num(row.stopped_at)},started] : [started];
      }).slice(0,2);
      const balance=(await c.query('SELECT balance_micro FROM coin_accounts WHERE user_id=$1',[auth.user_id])).rows[0];
      const history=(await c.query('SELECT * FROM coin_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100',[auth.user_id])).rows;
      const today=Date.parse(new Date(now+3*3_600_000).toISOString().slice(0,10)+'T00:00:00Z')-3*3_600_000;
      const earned=(await c.query("SELECT COALESCE(SUM(amount_micro),0) total,COALESCE(SUM(amount_micro) FILTER(WHERE created_at>=$2),0) today FROM coin_ledger WHERE user_id=$1 AND type='earning'",[auth.user_id,today])).rows[0];
      const plan=planFor(user,now);
      const bonus=await this.bonusChannel(c,session?.channel_key),channelMultiplier=bonus?num(bonus.multiplier_milli)/1000:1,own=session?.installation_id===auth.installation_id;
      return {version:2,currency:'WATCH_COIN',testOnly:true,auth:'ready',channelSubscribed:true,profile:{name:user.display_name},plan:plan===PLANS.free?'free':user.plan,planUntil:plan===PLANS.free?0:num(user.plan_until),autoStart:true,
        balanceMicro:num(balance?.balance_micro),todayMicro:num(earned.today),totalEarnedMicro:num(earned.total),
        sessionId:session?.id||null,lastSeq:session?.last_seq||0,armed:!!(own&&session.active),otherInstallation:!!(session?.active&&!own),
        running:!!(own&&session.active&&session.eligible&&session.reason==='playing'&&now-num(session.last_heartbeat)<=this.config.sessionTtlMs),reason:session?.reason||'waiting',
        elapsedMs:num(session?.elapsed_ms),sessionEarnedMicro:num(session?.earned_micro),settledAt:now,projectionUntil:now,carry:0,
        serverBaseRateMicro:BASE_COIN_RATE,serverRateMicro:BASE_COIN_RATE*plan.multiplier*(bonus?num(bonus.multiplier_milli):1000)/1000,planMultiplier:plan.multiplier,channelMultiplier,rewardMultiplier:plan.multiplier*channelMultiplier,
        scenario:'twitch',channelKey:session?.channel_key||'',sessionEvents,
        sessions:sessions.map(sessionView),
        history:history.map(row=>({id:row.id,type:row.type,amountMicro:num(row.amount_micro),at:num(row.created_at)}))};
  }
  async start(auth){
    return this.db.transaction(async c=>{
      await this.requireActiveSession(c,auth);
      await c.query("UPDATE watch_sessions SET active=false,eligible=false,reason='archived' WHERE user_id=$1 AND active AND economy_version=0",[auth.user_id]);
      const existing=(await c.query('SELECT * FROM watch_sessions WHERE user_id=$1 AND active',[auth.user_id])).rows[0];
      if(existing){if(existing.installation_id!==auth.installation_id)fail(409,'Сессия уже запущена на другом устройстве.');return {id:existing.id};}
      const id=randomUUID();
      // Starts can land in the same millisecond. Keep the latest session unambiguous.
      await c.query(`INSERT INTO watch_sessions(id,user_id,installation_id,created_at,economy_version)
        SELECT $1,$2,$3,GREATEST($4::bigint,COALESCE(MAX(created_at)+1,$4::bigint)),1
        FROM watch_sessions WHERE user_id=$2 AND economy_version=1`,[id,auth.user_id,auth.installation_id,this.now()]);
      return {id};
    });
  }
  async heartbeat(auth,input){
    if(!uuid(input?.id))fail(400,'Некорректная сессия.');
    if(!(await this.db.query('SELECT id FROM watch_sessions WHERE id=$1 AND user_id=$2 AND economy_version=1',[input.id,auth.user_id])).rowCount)fail(409,'Обновите расширение для начисления баллов.');
    return super.heartbeat(auth,input);
  }
  async withdraw(){fail(410,'Денежный вывод закрыт.');}
  async resolveWithdrawal(){fail(410,'Денежный вывод закрыт.');}
  async issueMini(c,userId){
    const token=randomBytes(32).toString('base64url');
    await c.query("INSERT INTO auth_sessions(token_hash,user_id,installation_id,expires_at,scope) VALUES($1,$2,$3,$4,'miniapp')",[hash(token),userId,randomUUID(),this.now()+3_600_000]);
    return {token,expiresAt:this.now()+3_600_000,environment:this.config.environment};
  }
  async miniLogin(initData){
    const telegramId=telegramIdentity(initData,this.config.botToken,this.now());
    return this.db.transaction(async c=>{
      const user=(await c.query('SELECT id FROM users WHERE telegram_id=$1',[telegramId])).rows[0];
      if(!user)fail(403,'Сначала войдите через Telegram в расширении Money Drops.');
      return this.issueMini(c,user.id);
    });
  }
  async createPreview(userId){
    if(this.config.environment==='production')fail(404,'Маршрут не найден.');
    if(!uuid(userId)||!(await this.db.query('SELECT id FROM users WHERE id=$1',[userId])).rowCount)fail(400,'Выберите пользователя.');
    const code=randomBytes(32).toString('base64url');
    await this.db.query('DELETE FROM miniapp_previews WHERE expires_at<$1',[this.now()]);
    await this.db.query('INSERT INTO miniapp_previews(code_hash,user_id,expires_at) VALUES($1,$2,$3)',[hash(code),userId,this.now()+60_000]);
    return {code,expiresAt:this.now()+60_000};
  }
  async consumePreview(code){
    if(this.config.environment==='production')fail(404,'Маршрут не найден.');
    if(typeof code!=='string'||code.length>128)fail(401,'Ссылка входа устарела.');
    return this.db.transaction(async c=>{
      const row=(await c.query('DELETE FROM miniapp_previews WHERE code_hash=$1 AND expires_at>$2 RETURNING user_id',[hash(code),this.now()])).rows[0];
      if(!row)fail(401,'Ссылка входа устарела. Откройте новую из админки.');
      return this.issueMini(c,row.user_id);
    });
  }
  async caseView(c,userId){
    const week=weekAt(this.now()),period=(await c.query('SELECT * FROM case_periods WHERE id=$1',[week.id])).rows[0];
    const used=await caseLimitUsed(c,userId,week.id);
    const rows=period?(await c.query('SELECT s.* FROM case_slots s LEFT JOIN case_openings o ON o.slot_id=s.id WHERE s.period_id=$1 AND o.id IS NULL ORDER BY s.rarity,s.name,s.id',[week.id])).rows:[];
    const groups=new Map();for(const row of rows){const key=JSON.stringify([row.name,row.rarity,num(row.exchange_micro)]);let group=groups.get(key);if(!group){group={name:row.name,rarity:row.rarity,exchangeMicro:num(row.exchange_micro),count:0};groups.set(key,group);}group.count++;}
    return {id:week.id,title:'Weekly Drop',startsAt:week.start,endsAt:week.end,timezone:'Europe/Moscow',version:period?.version||0,priceMicro:num(period?.price_micro)||1000*COIN,
      published:!!period?.published,remaining:rows.length,used,weeklyLimit:1,testOnly:true,
      groups:[...groups.values()].map(group=>({...group,probability:rows.length?group.count/rows.length:0})),canOpen:!!period?.published&&rows.length>0&&!used};
  }
  async miniState(auth){
    return this.db.transaction(async c=>{
      const account=await this.accountSnapshot(c,auth);
      const inventory=(await c.query('SELECT o.*,s.name,s.rarity FROM case_openings o JOIN case_slots s ON s.id=o.slot_id WHERE o.user_id=$1 ORDER BY o.created_at DESC',[auth.user_id])).rows;
      return {...account,case:await this.caseView(c,auth.user_id),inventory:inventory.map(openingView)};
    });
  }
  async openCase(auth,input){
    if(!uuid(input.requestKey)||!Number.isSafeInteger(input.version))fail(400,'Некорректное открытие кейса.');
    return this.db.transaction(async c=>{
      const replay=(await c.query('SELECT o.*,s.name,s.rarity FROM case_openings o JOIN case_slots s ON s.id=o.slot_id WHERE o.user_id=$1 AND o.request_key=$2',[auth.user_id,input.requestKey])).rows[0];
      if(replay)return openingView(replay);
      await this.settle(c);
      const week=weekAt(this.now()),period=(await c.query('SELECT * FROM case_periods WHERE id=$1 FOR UPDATE',[week.id])).rows[0];
      if(!period?.published)fail(409,'Кейс пока недоступен. Баллы сохранены.');
      if(await caseLimitUsed(c,auth.user_id,week.id))fail(409,'Кейс этой недели уже открыт.');
      if(period.version!==input.version)fail(409,'Состав кейса изменился. Проверьте обновлённые вероятности.');
      const slots=(await c.query('SELECT s.* FROM case_slots s LEFT JOIN case_openings o ON o.slot_id=s.id WHERE s.period_id=$1 AND o.id IS NULL ORDER BY s.id',[week.id])).rows;
      if(!slots.length)fail(409,'Предметы этой недели закончились. Баллы сохранены.');
      const slot=slots[randomInt(slots.length)];
      if(num(period.allocated_cents)+slot.cost_cents>period.budget_cents)fail(409,'Лимит фонда исчерпан.');
      const charged=await c.query('UPDATE coin_accounts SET balance_micro=balance_micro-$2 WHERE user_id=$1 AND balance_micro>=$2 RETURNING user_id',[auth.user_id,num(period.price_micro)]);
      if(!charged.rowCount)fail(409,'Недостаточно баллов. Продолжайте просмотр.');
      const id=randomUUID(),now=this.now();
      await c.query('INSERT INTO case_openings(id,user_id,period_id,slot_id,request_key,price_micro,exchange_micro,created_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id,auth.user_id,week.id,slot.id,input.requestKey,period.price_micro,slot.exchange_micro,now]);
      await c.query('UPDATE case_periods SET allocated_cents=allocated_cents+$2,version=version+1 WHERE id=$1',[week.id,slot.cost_cents]);
      await c.query("INSERT INTO coin_ledger(id,user_id,type,amount_micro,reference_id,created_at) VALUES($1,$2,'case_open',$3,$4,$5)",[randomUUID(),auth.user_id,-num(period.price_micro),id,now]);
      return openingView({id,user_id:auth.user_id,request_key:input.requestKey,period_id:week.id,name:slot.name,rarity:slot.rarity,state:'owned',price_micro:period.price_micro,exchange_micro:slot.exchange_micro,created_at:now});
    });
  }
  async resetCaseLimit({userId,openingId}){
    if(!uuid(userId)||!uuid(openingId))fail(400,'Выберите пользователя с использованным лимитом кейсов.');
    return this.db.transaction(async c=>{
      const now=this.now(),week=weekAt(now);
      // Bind a reset to its opening so retrying it cannot release the next opening.
      const changed=await c.query(`UPDATE case_openings SET quota_reset_at=$4
        WHERE id=$1 AND user_id=$2 AND period_id=$3 AND quota_reset_at IS NULL`,[openingId,userId,week.id,now]);
      return {reset:changed.rowCount>0};
    });
  }
  async exchange(auth,id){
    if(!uuid(id))fail(400,'Некорректный предмет.');
    return this.db.transaction(async c=>{
      const row=(await c.query('SELECT o.*,s.name,s.rarity FROM case_openings o JOIN case_slots s ON s.id=o.slot_id WHERE o.id=$1 AND o.user_id=$2 FOR UPDATE OF o',[id,auth.user_id])).rows[0];
      if(!row)fail(404,'Предмет не найден.');
      if(row.state==='exchanged')return openingView(row);
      const now=this.now();await c.query("UPDATE case_openings SET state='exchanged',exchanged_at=$2 WHERE id=$1",[id,now]);
      await c.query('INSERT INTO coin_accounts(user_id,balance_micro) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET balance_micro=coin_accounts.balance_micro+EXCLUDED.balance_micro',[auth.user_id,num(row.exchange_micro)]);
      if(num(row.exchange_micro))await c.query("INSERT INTO coin_ledger(id,user_id,type,amount_micro,reference_id,created_at) VALUES($1,$2,'skin_exchange',$3,$4,$5)",[randomUUID(),auth.user_id,num(row.exchange_micro),id,now]);
      return openingView({...row,state:'exchanged',exchanged_at:now});
    });
  }
  async configureFund(input){
    const week=weekAt(this.now()),id=input.id||week.id;
    if(![week.id,weekAt(week.end).id].includes(id))fail(400,'Выберите текущую или следующую неделю.');
    const target=weekAt(Date.parse(id+'T12:00:00+03:00'));
    const budget=input.budgetCents??5000,price=input.priceCoins??1000,groups=input.groups??DEFAULT_GROUPS;
    if(!Number.isSafeInteger(budget)||budget<1||budget>5000||!Number.isSafeInteger(price)||price<1||price>1_000_000||!Array.isArray(groups)||groups.length>20||typeof input.published!=='boolean')fail(400,'Некорректные условия фонда.');
    let total=0,count=0;
    for(const group of groups){if(typeof group.name!=='string'||!group.name.trim()||group.name.length>80||!['common','uncommon','rare'].includes(group.rarity)||!Number.isSafeInteger(group.count)||group.count<1||group.count>500||!Number.isSafeInteger(group.costCents)||group.costCents<1||!Number.isSafeInteger(group.exchangeCoins)||group.exchangeCoins<0||group.exchangeCoins>=price)fail(400,'Некорректная группа предметов. Обмен должен быть дешевле кейса.');total+=group.count*group.costCents;count+=group.count;}
    if(input.published&&!count)fail(400,'Пустой фонд можно сохранить только как черновик.');
    if(total>budget||count>1000)fail(400,'Запас превышает недельный бюджет или лимит предметов.');
    return this.db.transaction(async c=>{
      if((await c.query('SELECT id FROM case_openings WHERE period_id=$1',[id])).rowCount)fail(409,'Фонд уже используется. Можно только приостановить или возобновить его.');
      await c.query(`INSERT INTO case_periods(id,starts_at,ends_at,budget_cents,price_micro,published) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET budget_cents=$4,price_micro=$5,published=$6,version=case_periods.version+1`,[id,target.start,target.end,budget,price*COIN,input.published]);
      if((await c.query('SELECT id FROM case_slots WHERE period_id=$1 AND origin_slot_id IS NOT NULL',[id])).rowCount)fail(409,'Фонд содержит перенесённые предметы. Используйте приостановку вместо замены состава.');
      await c.query('DELETE FROM case_slots WHERE period_id=$1',[id]);
      for(const group of groups)for(let n=0;n<group.count;n++)await c.query('INSERT INTO case_slots(id,period_id,name,rarity,cost_cents,exchange_micro) VALUES($1,$2,$3,$4,$5,$6)',[randomUUID(),id,group.name.trim(),group.rarity,group.costCents,group.exchangeCoins*COIN]);
      return {id,totalCents:total,count,testOnly:true};
    });
  }
  async toggleFund(id,published){
    if(typeof id!=='string'||typeof published!=='boolean')fail(400,'Некорректный фонд.');
    return this.db.transaction(async c=>{const row=await c.query('UPDATE case_periods SET published=$2,version=version+1 WHERE id=$1 RETURNING id',[id,published]);if(!row.rowCount)fail(404,'Фонд не найден.');return {ok:true};});
  }
  async rolloverFund(input){
    const week=weekAt(this.now());
    if(typeof input.sourceId!=='string'||![week.id,weekAt(week.end).id].includes(input.targetId))fail(400,'Некорректный перенос фонда.');
    return this.db.transaction(async c=>{
      const source=(await c.query('SELECT * FROM case_periods WHERE id=$1',[input.sourceId])).rows[0];
      const target=(await c.query('SELECT * FROM case_periods WHERE id=$1',[input.targetId])).rows[0];
      if(!source||num(source.ends_at)>this.now()||!target||target.published||input.sourceId>=input.targetId)fail(409,'Источник должен завершиться, а целевой фонд должен быть черновиком.');
      if((await c.query('SELECT id FROM case_openings WHERE period_id=$1',[input.targetId])).rowCount)fail(409,'Целевой фонд уже использован.');
      const slots=(await c.query("SELECT s.* FROM case_slots s LEFT JOIN case_openings o ON o.slot_id=s.id WHERE s.period_id=$1 AND (o.id IS NULL OR o.state='exchanged') AND NOT EXISTS(SELECT 1 FROM case_slots child WHERE child.origin_slot_id=s.id) ORDER BY s.id",[input.sourceId])).rows;
      if(!slots.length)return {count:0,testOnly:true};
      const existing=num((await c.query('SELECT COALESCE(SUM(cost_cents),0) total FROM case_slots WHERE period_id=$1',[input.targetId])).rows[0].total);
      if(existing+slots.reduce((sum,s)=>sum+s.cost_cents,0)>target.budget_cents||slots.some(s=>num(s.exchange_micro)>=num(target.price_micro)))fail(409,'Перенос превышает бюджет или сумму обмена целевого кейса.');
      for(const slot of slots)await c.query('INSERT INTO case_slots(id,period_id,name,rarity,cost_cents,exchange_micro,origin_slot_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[randomUUID(),input.targetId,slot.name,slot.rarity,slot.cost_cents,slot.exchange_micro,slot.id]);
      await c.query('UPDATE case_periods SET version=version+1 WHERE id=$1',[input.targetId]);
      return {count:slots.length,testOnly:true};
    });
  }
  async grantCoins(input){
    if(this.config.environment==='production')fail(404,'Тестовое пополнение недоступно в prod.');
    if(!uuid(input.userId)||!uuid(input.requestKey)||!Number.isSafeInteger(input.coins)||input.coins<1||input.coins>10000)fail(400,'Укажите от 1 до 10 000 тестовых баллов.');
    return this.db.transaction(async c=>{
      if(!(await c.query('SELECT id FROM users WHERE id=$1',[input.userId])).rowCount)fail(404,'Пользователь не найден.');
      const old=(await c.query("SELECT id FROM coin_ledger WHERE user_id=$1 AND reference_id=$2 AND type='test_grant'",[input.userId,input.requestKey])).rowCount;if(old)return {ok:true};
      await c.query('INSERT INTO coin_accounts(user_id,balance_micro) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET balance_micro=coin_accounts.balance_micro+EXCLUDED.balance_micro',[input.userId,input.coins*COIN]);
      await c.query("INSERT INTO coin_ledger(id,user_id,type,amount_micro,reference_id,created_at) VALUES($1,$2,'test_grant',$3,$4,$5)",[randomUUID(),input.userId,input.coins*COIN,input.requestKey,this.now()]);return {ok:true};
    });
  }
}
