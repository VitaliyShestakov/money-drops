import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { readFile } from 'node:fs/promises';
import { sameSecret, fail, subscriptionRequired } from './service.js';
import { weekAt } from './coins.js';
const bearer=req=>/^Bearer ([A-Za-z0-9_-]+)$/.exec(req.headers.authorization||'')?.[1]||'';
const origins=/^(https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?|chrome-extension:\/\/[a-p]{32})$/;
async function jsonBody(req) {
  let text='';
  for await (const chunk of req) { text+=chunk; if (Buffer.byteLength(text)>8192) fail(413,'Запрос слишком большой.'); }
  try { const value=JSON.parse(text||'{}'); if (!value || typeof value!=='object' || Array.isArray(value)) throw new Error(); return value; }
  catch { fail(400,'Некорректный JSON.'); }
}
export function createApi(service, telegram) {
  const buckets=new Map();
  return createServer(async(req,res)=>{
    const respond=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(value));};
    try {
      res.setHeader('X-Money-Drops-Environment',service.config.environment);
      res.setHeader('Access-Control-Expose-Headers','X-Money-Drops-Environment');
      const origin=req.headers.origin;
      if (origin) {
        const miniOrigin=service.config.miniappUrl?new URL(service.config.miniappUrl).origin:'';
        const allowed=origin===miniOrigin||origin===service.config.apiPublicUrl||(service.config.environment==='production'?service.config.allowedOrigins.includes(origin):origins.test(origin)||service.config.allowedOrigins.includes(origin));
        if (!allowed) fail(403,'Источник запроса не разрешён.');
        res.setHeader('Access-Control-Allow-Origin',origin);res.setHeader('Vary','Origin');
      }
      res.setHeader('Access-Control-Allow-Headers','Authorization, Content-Type');
      res.setHeader('Access-Control-Allow-Methods','GET, POST, PATCH, OPTIONS');
      if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
      const forwarded=String(req.headers['x-forwarded-for']||'').split(',').at(-1).trim();
      const now=Date.now(), ip=service.config.trustProxy&&isIP(forwarded)?forwarded:req.socket.remoteAddress;
      let bucket=buckets.get(ip);
      if(!bucket||now-bucket.start>60_000){bucket={start:now,count:0};if(buckets.size>5000)buckets.clear();buckets.set(ip,bucket);}
      if(++bucket.count>600)fail(429,'Слишком много запросов. Попробуйте позже.');
      const url=new URL(req.url,'http://localhost'),path=url.pathname;
      if(req.method==='GET'&&['/miniapp','/miniapp/','/miniapp/app.js','/miniapp/styles.css','/miniapp/onest-cyrillic.woff2','/miniapp/onest-latin.woff2'].includes(path)){
        const file=['/miniapp','/miniapp/'].includes(path)?'index.html':path.split('/').at(-1);
        const content=await readFile(new URL('../public/miniapp/'+file,import.meta.url));
        res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':file.endsWith('.woff2')?'font/woff2':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self' https://telegram.org; style-src 'self'; connect-src 'self'; img-src 'self' data:; font-src 'self'; frame-ancestors https://web.telegram.org https://*.web.telegram.org",'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});return res.end(content);
      }
      if(req.method==='GET'&&['/admin','/admin.js','/admin.css'].includes(path)){
        const file=path==='/admin'?'admin.html':path.slice(1);
        const content=await readFile(new URL(`../public/${file}`,import.meta.url));
        res.writeHead(200,{'Content-Type':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8','Cache-Control':'no-store','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer'});return res.end(content);
      }
      if(path==='/health'&&req.method==='GET'){
        await service.db.query('SELECT 1');
        return respond(200,{ok:true,environment:service.config.environment,money:'test_only',currency:service.coins?'WATCH_COIN':'RUB',testOnly:true,telegram:telegram.status});
      }
      if(path==='/v1/config'&&req.method==='GET')return respond(200,{environment:service.config.environment,money:'test_only',botUsername:service.config.botUsername,channelUrl:service.config.channelUrl,telegram:telegram.status,currency:service.coins?'WATCH_COIN':'RUB',miniappUrl:service.config.miniappUrl||'',weeklyCaseLimit:1});
      if(path==='/v1/channels'&&req.method==='GET')return respond(200,await service.channels());
      if(path==='/v1/auth/start'&&req.method==='POST'){
        if(telegram.status!=='ready')fail(503,'Вход через Telegram временно недоступен. Попробуйте позже.');
        const body=await jsonBody(req);return respond(201,await service.createChallenge(body.installationId));
      }
      if(path==='/v1/auth/poll'&&req.method==='POST'){const b=await jsonBody(req);return respond(200,await service.poll(b.id,b.pollToken));}
      if(service.coins&&path==='/v1/miniapp/auth'&&req.method==='POST')return respond(200,await service.miniLogin((await jsonBody(req)).initData));
      if(service.coins&&path==='/v1/miniapp/preview'&&req.method==='POST')return respond(200,await service.consumePreview((await jsonBody(req)).code));
      if(service.coins&&path.startsWith('/v1/miniapp/')){
        const auth=await service.auth(bearer(req),'miniapp');
        if(path==='/v1/miniapp/state'&&req.method==='GET')return respond(200,await service.miniState(auth));
        if(path==='/v1/miniapp/open'&&req.method==='POST')return respond(200,await service.openCase(auth,await jsonBody(req)));
        const exchange=/^\/v1\/miniapp\/inventory\/([0-9a-f-]+)\/exchange$/.exec(path);
        if(exchange&&req.method==='POST')return respond(200,await service.exchange(auth,exchange[1]));
        if(path==='/v1/miniapp/logout'&&req.method==='POST'){await service.db.query('DELETE FROM auth_sessions WHERE token_hash=$1',[auth.token_hash]);return respond(200,{ok:true});}
        fail(404,'Маршрут не найден.');
      }
      if(path.startsWith('/v1/dev/')&&service.config.environment==='production')fail(404,'Маршрут не найден.');
      if(path.startsWith('/v1/admin/')||path==='/v1/dev/login'){
        if(!sameSecret(bearer(req),service.config.adminToken))fail(401,'Нужен ключ администратора окружения.');
        if(path==='/v1/dev/login'&&req.method==='POST'){
          if(!service.config.devAuth)fail(403,'Тестовый обход Telegram выключен.');
          const b=await jsonBody(req);return respond(201,await service.devLogin(b.installationId,b.telegramId));
        }
        if(service.coins&&path==='/v1/admin/coins'&&req.method==='POST')return respond(200,await service.grantCoins(await jsonBody(req)));
        if(service.coins&&path==='/v1/admin/miniapp-preview'&&req.method==='POST')return respond(200,await service.createPreview((await jsonBody(req)).userId));
        if(service.coins&&path==='/v1/admin/fund'&&req.method==='POST')return respond(200,await service.configureFund(await jsonBody(req)));
        if(service.coins&&path==='/v1/admin/fund/rollover'&&req.method==='POST')return respond(200,await service.rolloverFund(await jsonBody(req)));
        if(service.coins&&path==='/v1/admin/fund/status'&&req.method==='POST'){const b=await jsonBody(req);return respond(200,await service.toggleFund(b.id,b.published));}
        if(service.coins&&path==='/v1/admin/case-limit/reset'&&req.method==='POST')return respond(200,await service.resetCaseLimit(await jsonBody(req)));
        if(service.coins&&path==='/v1/admin/overview'&&req.method==='GET'){
          const week=weekAt(service.now());
          const users=(await service.db.query(`SELECT u.id,u.display_name,u.plan,u.plan_until,COALESCE(a.balance_micro,0) balance_micro,o.id AS quota_opening_id
            FROM users u LEFT JOIN coin_accounts a ON a.user_id=u.id
            LEFT JOIN case_openings o ON o.user_id=u.id AND o.period_id=$1 AND o.quota_reset_at IS NULL
            ORDER BY u.created_at DESC LIMIT 200`,[week.id])).rows;
          const funds=(await service.db.query('SELECT p.*,(SELECT COUNT(*) FROM case_slots s WHERE s.period_id=p.id) total,(SELECT COUNT(*) FROM case_openings o WHERE o.period_id=p.id) opened FROM case_periods p ORDER BY p.starts_at DESC LIMIT 12')).rows;
          const metrics=(await service.db.query('SELECT type,COUNT(*) count,COALESCE(SUM(amount_micro),0) amount_micro FROM coin_ledger GROUP BY type')).rows;
          return respond(200,{week,users,funds,metrics,channels:(await service.channels(true)).channels,telegram:telegram.status,environment:service.config.environment,currency:'WATCH_COIN',testOnly:true,miniappUrl:service.config.miniappUrl||''});
        }
        if(path==='/v1/admin/overview'&&req.method==='GET'){
          const users=(await service.db.query('SELECT id,display_name,plan,plan_until,balance_micro,reserved_micro,created_at FROM users ORDER BY created_at DESC LIMIT 200')).rows;
          const withdrawals=(await service.db.query('SELECT id,user_id,amount_micro,status,created_at FROM withdrawals ORDER BY created_at DESC LIMIT 100')).rows;
          const periods=(await service.db.query('SELECT * FROM reward_periods ORDER BY starts_at DESC LIMIT 6')).rows;
          const channelData=await service.channels(true);
          return respond(200,{users,withdrawals,periods,channels:channelData.channels,telegram:telegram.status,environment:service.config.environment,money:'test_only'});
        }
        if(path==='/v1/admin/channel'&&req.method==='POST')return respond(200,await service.saveChannel(await jsonBody(req)));
        if(path==='/v1/admin/plan'&&req.method==='POST'){const b=await jsonBody(req);await service.grantPlan(b.userId,b.plan);return respond(200,{ok:true});}
        if(service.coins&&path==='/v1/admin/withdrawal')fail(410,'Денежный вывод закрыт.');
        if(path==='/v1/admin/withdrawal'&&req.method==='POST'){const b=await jsonBody(req);await service.resolveWithdrawal(b.id,b.status);return respond(200,{ok:true,money:'test_only'});}
        fail(404,'Маршрут не найден.');
      }
      if(service.coins&&(path==='/v1/withdrawals'||path==='/v1/admin/withdrawal'))fail(410,'Денежный вывод закрыт. Баллы за просмотр можно потратить внутри MoneyDrops.');
      const auth=await service.auth(bearer(req));
      if(path!=='/v1/logout' && await telegram.checkActiveSubscription?.(auth.telegram_id)===false)subscriptionRequired();
      if(path==='/v1/me'&&req.method==='GET')return respond(200,await service.snapshot(auth));
      if(service.coins&&path==='/v1/sessions/history'&&req.method==='GET')return respond(200,await service.sessionHistory(auth,url.searchParams));
      if(path==='/v1/logout'&&req.method==='POST'){await service.db.query('DELETE FROM auth_sessions WHERE token_hash=$1',[auth.token_hash]);return respond(200,{ok:true});}
      if(path==='/v1/sessions/start'&&req.method==='POST')return respond(200,await service.start(auth));
      if(path==='/v1/sessions/stop'&&req.method==='POST'){await service.stop(auth,(await jsonBody(req)).id);return respond(200,{ok:true});}
      if(path==='/v1/sessions/heartbeat'&&req.method==='POST')return respond(200,await service.heartbeat(auth,await jsonBody(req)));
      // Older extensions may still send a preference. Viewing starts automatically for every plan.
      if(path==='/v1/settings'&&req.method==='PATCH'){
        const {autoStart}=await jsonBody(req);
        if(typeof autoStart!=='boolean')fail(400,'Некорректная настройка.');
        return respond(200,{ok:true,autoStart:true});
      }
      if(path==='/v1/withdrawals'&&req.method==='POST'){const b=await jsonBody(req);return respond(201,await service.withdraw(auth,b.wallet,b.requestKey));}
      fail(404,'Маршрут не найден.');
    }catch(error){if(!res.headersSent){if(!error.status)console.error('API request failed:',error.code||error.name);respond(error.status||500,{error:error.status?error.message:'Ошибка сервера. Повторите запрос позже.',code:error.publicCode});}else res.end();}
  });
}
