import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID,createHmac } from 'node:crypto';
import pg from 'pg';
import { database } from '../src/db.js';
import { CoinsService,COIN,weekAt } from '../src/coins.js';
import { createApi } from '../src/http.js';
import { configFromEnv } from '../src/config.js';

test('coins + weekly cases: isolated ledgers, scopes, atomic stock, exchange, rollover and budget',async t=>{
 const owner=new pg.Pool({connectionString:process.env.DATABASE_URL}),schema='md_coins_'+randomUUID().replaceAll('-','');await owner.query(`CREATE SCHEMA ${schema}`);
 const url=new URL(process.env.DATABASE_URL);url.searchParams.set('options','-c search_path='+schema);const db=database(url.toString());await db.init('test');
 let now=Date.parse('2026-11-17T12:00:00Z');const config={...configFromEnv({}),environment:'test',adminToken:'coin-fixture-admin-key-32-characters',botToken:'fixture-only',devAuth:true};
 const service=new CoinsService(db,config,()=>now),server=createApi(service,{status:'ready'});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 async function req(path,body,token=config.adminToken){const response=await fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},...(body?{body:JSON.stringify(body)}:{})});return {status:response.status,body:await response.json()};}
 let seq=0,position=0,session,viewer,one,two,three,oldWeek;
 const grant=async user=>service.grantCoins({userId:user.ext.user_id,coins:1000,requestKey:randomUUID()});
 let serial=100000;
 async function user(){const login=await service.devLogin(randomUUID(),String(++serial)),ext=await service.auth(login.token),preview=await service.createPreview(ext.user_id),miniLogin=await service.consumePreview(preview.code),mini=await service.auth(miniLogin.token,'miniapp');return {ext,mini,token:login.token,miniToken:miniLogin.token};}
 async function beat(extra={}){return service.heartbeat(viewer.ext,{id:session,seq:++seq,sample:{platform:'Twitch',twitchAuthenticated:true,live:true,contentKey:'/stariy_bog',playing:true,visible:true,focused:true,audible:true,seeking:false,position,...extra}});}
 try{
  await t.test('legacy rubles stay archived; watch coins start at zero and use fixed multiplied rates',async()=>{
   viewer=await user();await db.query('UPDATE users SET balance_micro=12480000 WHERE id=$1',[viewer.ext.user_id]);
   const legacy=randomUUID();await db.query('INSERT INTO watch_sessions(id,user_id,installation_id,created_at,earned_micro) VALUES($1,$2,$3,$4,9999999)',[legacy,viewer.ext.user_id,viewer.ext.installation_id,now]);
   assert.equal((await service.snapshot(viewer.ext)).balanceMicro,0);session=(await service.start(viewer.ext)).id;assert.equal((await db.query('SELECT active FROM watch_sessions WHERE id=$1',[legacy])).rows[0].active,false);
   await beat();now+=5000;position+=5;await beat();let state=await service.snapshot(viewer.ext);assert.equal(state.balanceMicro,138888);assert.equal(state.serverRateMicro,100*COIN);
   await service.saveChannel({channel:'stariy_bog',multiplier:1.5,enabled:true});await service.grantPlan(viewer.ext.user_id,'boost');await beat();now+=5000;position+=5;await beat();state=await service.snapshot(viewer.ext);assert.equal(state.serverRateMicro,300*COIN);assert.equal(state.channelKey,'stariy_bog');assert.equal(state.balanceMicro,555555);assert.equal(state.sessions[0].earnedMicro,state.sessionEarnedMicro);assert.equal(state.sessions[0].elapsedMs,state.elapsedMs);assert.equal(state.sessions[0].active,true);
   await service.saveChannel({channel:'stariy_bog',multiplier:1.14,enabled:true});assert.equal((await service.snapshot(viewer.ext)).serverRateMicro,228*COIN,'decimal bonus coefficients expose exact integer microcoin rates');await service.saveChannel({channel:'stariy_bog',multiplier:1.5,enabled:true});
   const duplicate=await service.heartbeat(viewer.ext,{id:session,seq,sample:{}});assert.equal(duplicate.duplicate,true);assert.equal((await service.snapshot(viewer.ext)).balanceMicro,state.balanceMicro);
   await beat({audible:false});now+=5000;position+=5;await beat({audible:false});assert.equal((await service.snapshot(viewer.ext)).balanceMicro,state.balanceMicro);
   await beat({platform:'Other',contentKey:'/foreign',audible:true});now+=5000;position+=5;await beat({platform:'Other',contentKey:'/foreign',audible:true});assert.equal((await service.snapshot(viewer.ext)).balanceMicro,state.balanceMicro,'unsupported platforms never earn coins');assert.equal((await service.snapshot(viewer.ext)).running,false);
   const secondLogin=await service.devLogin(randomUUID(),'100001');await assert.rejects(service.start(await service.auth(secondLogin.token)),/другом устройстве/);
   assert.equal(Number((await db.query('SELECT balance_micro FROM users WHERE id=$1',[viewer.ext.user_id])).rows[0].balance_micro),12480000);await service.stop(viewer.ext);
  });
  await t.test('only a confirmed live channel earns across clip, archive and offline playback',async()=>{
   session=(await service.start(viewer.ext)).id;
   const tick=async(extra)=>{now+=5000;position+=5;return beat(extra);};
   await tick({});await tick({});
   const liveBalance=(await service.snapshot(viewer.ext)).balanceMicro;
   for(const sample of [
    {contentKey:'/stariy_bog/clip/Example',live:true},
    {contentKey:'/videos/123456',live:true},
    {contentKey:'/stariy_bog/videos',live:true},
    {live:false},
    {live:undefined}
   ]){
    assert.equal((await tick(sample)).eligible,false);
    assert.equal((await tick(sample)).eligible,false);
    const status=await service.snapshot(viewer.ext);
    assert.equal(status.reason,'not_live');
    assert.equal(status.running,false);
    assert.equal(status.balanceMicro,liveBalance);
   }
   assert.equal((await tick({})).eligible,false);
   assert.equal((await service.snapshot(viewer.ext)).balanceMicro,liveBalance,'returning to live does not credit the time spent away');
   assert.equal((await tick({})).eligible,true);
   assert.ok((await service.snapshot(viewer.ext)).balanceMicro>liveBalance);
   await service.stop(viewer.ext);
  });
  await t.test('guest and unknown Twitch sessions never earn; login resumes without crediting the guest interval',async()=>{
   session=(await service.start(viewer.ext)).id;
   const tick=async(extra)=>{now+=5000;position+=5;return beat(extra);};
   await tick({});await tick({});
   const balance=(await service.snapshot(viewer.ext)).balanceMicro;
   for(const twitchAuthenticated of [false,undefined,'true']){
    assert.equal((await tick({twitchAuthenticated})).eligible,false);
    assert.equal((await tick({twitchAuthenticated})).eligible,false);
    const state=await service.snapshot(viewer.ext);
    assert.equal(state.reason,'twitch_auth_required');assert.equal(state.running,false);assert.equal(state.balanceMicro,balance);
   }
   assert.equal((await tick({})).eligible,false);assert.equal((await service.snapshot(viewer.ext)).balanceMicro,balance);
   assert.equal((await tick({})).eligible,true);assert.ok((await service.snapshot(viewer.ext)).balanceMicro>balance);
   await service.stop(viewer.ext);
  });
  await t.test('short pauses keep a session and long pauses close it after its last valid sample',async()=>{
   const account=await user();
   const opened=await Promise.all([service.start(account.ext),service.start(account.ext)]);
   const {id}=opened[0];
   assert.equal(opened[1].id,id);
   let n=0;
   const tick=async(audible,advance=5000)=>{
    now+=advance;
    return service.heartbeat(account.ext,{id,seq:++n,sample:{
     platform:'Twitch',contentKey:'/fixture_stream',position:n*5,twitchAuthenticated:true,live:true,playing:true,
     visible:true,focused:true,audible,seeking:false,
    }});
   };
   await tick(true);
   await tick(true);
   const lastValidAt=now;
   const active=await service.snapshot(account.ext);
   assert.equal(active.balanceMicro,138888);
   await tick(false);
   const paused=await service.snapshot(account.ext);
   assert.equal(paused.armed,true);
   assert.equal(paused.running,false);
   await tick(false,55_001);
   const expired=await service.snapshot(account.ext);
   assert.equal(expired.armed,false);
   assert.equal(expired.balanceMicro,active.balanceMicro);
   assert.equal(expired.sessions[0].endedAt,lastValidAt);
   assert.notEqual((await service.start(account.ext)).id,id);
   await assert.rejects(service.grantPlan(account.ext.user_id,'auto'),/Некорректный тариф/);
  });
  await t.test('migration converts legacy Auto accounts to Free and preserves their coins',async()=>{
   const account=await user(),boosted=await user();
   await grant(account);
   await service.grantPlan(boosted.ext.user_id,'boost');
   await db.query("ALTER TABLE users DROP CONSTRAINT users_plan_check, ADD CONSTRAINT users_plan_check CHECK (plan IN ('free','auto','boost'))");
   await db.query("UPDATE users SET plan='auto',plan_until=$2,auto_start=false WHERE id=$1",[account.ext.user_id,now+86_400_000]);
   await db.init('test');
   const migrated=await service.snapshot(account.ext);
   assert.equal(migrated.plan,'free');
   assert.equal(migrated.autoStart,true);
   assert.equal(migrated.planUntil,0);
   assert.equal(migrated.balanceMicro,1000*COIN);
   assert.equal((await service.snapshot(boosted.ext)).plan,'boost');
  });
  await t.test('recent viewing activity records confirmed starts and explicit stops once',async()=>{
   const distinct=await user();
   assert.deepEqual((await service.snapshot(distinct.ext)).sessionEvents,[]);
   const started=now;
   const first=await service.start(distinct.ext);
   assert.deepEqual(await service.start(distinct.ext),first);
   assert.deepEqual((await service.snapshot(distinct.ext)).sessionEvents,[{kind:'started',at:started}]);
   now+=1_000;
   const stopped=now;
   await service.stop(distinct.ext);
   await service.stop(distinct.ext);
   assert.deepEqual((await req('/v1/me',null,distinct.token)).body.sessionEvents,[{kind:'stopped',at:stopped},{kind:'started',at:started}]);
   const records=(await service.snapshot(distinct.ext)).sessions;
   assert.equal(records.length,1);assert.equal(records[0].id,first.id);
   assert.equal(records[0].startedAt,started);assert.equal(records[0].endedAt,stopped);
   assert.equal(records[0].active,false);assert.equal(records[0].earnedMicro,0);
   assert.equal((await service.snapshot(viewer.ext)).sessions.some(row=>row.id===first.id),false);

   now+=1_000;
   await service.start(distinct.ext);
   assert.deepEqual((await service.snapshot(distinct.ext)).sessionEvents,[{kind:'started',at:now},{kind:'stopped',at:stopped}]);
   await service.stop(distinct.ext);
  });
  await t.test('session history filters and paginates every confirmed session of the authenticated viewer', async () => {
   const account = await user();
   await db.query(`INSERT INTO watch_sessions(id,user_id,installation_id,created_at,stopped_at,active,economy_version,channel_key,elapsed_ms,earned_micro)
     SELECT gen_random_uuid(),$1,$2,$3::bigint-i*1000,$3::bigint-i*1000+500,false,1,
       CASE WHEN i=107 THEN 'history_tail' ELSE 'history_channel' END,3600,CASE WHEN i%2=0 THEN 150000 ELSE 100000 END
     FROM generate_series(1,107) AS i`, [account.ext.user_id, account.ext.installation_id, now]);
   const running = await service.start(account.ext);
   assert.equal((await service.snapshot(account.ext)).sessions.length, 100);
   let after = '', seen = new Set();
   do {
    const { status, body } = await req('/v1/sessions/history?sort=rate'+(after ? '&after='+encodeURIComponent(after) : ''), null, account.token);
    assert.equal(status, 200);
    assert.ok(body.sessions.length > 0 && body.sessions.length <= 30);
    for (const row of body.sessions) {
     assert.equal(row.active, false);
     assert.notEqual(row.id, running.id);
     assert.ok([100*COIN, 150*COIN].includes(row.rateMicro));
     assert.ok(!seen.has(row.id));
     seen.add(row.id);
    }
    after = body.nextCursor;
   } while (after);
   assert.equal(seen.size, 107);
   const match = await req('/v1/sessions/history?q=%40HISTORY_TAIL&rate=base&from='+(now-108000)+'&to='+(now-106000), null, account.token);
   assert.deepEqual(match.body.sessions.map(row => row.channel), ['history_tail']);
   assert.equal((await req('/v1/sessions/history?q=history_tail&rate=boosted', null, account.token)).body.sessions.length, 0);
   assert.equal((await req('/v1/sessions/history?q=history_tail', null, viewer.token)).body.sessions.length, 0);
   assert.equal((await req('/v1/sessions/history?after=invalid', null, account.token)).status, 400);
   assert.equal((await req('/v1/sessions/history', null, account.miniToken)).status, 403);
   await service.stop(account.ext);
  });
  await t.test('rapid restarts preserve short verified intervals and ignore a stop for an older session',async()=>{
   const account=await user();
   let balance=0, previousId;
   for(const duration of [3600,4100,3900,4500]){
    const {id}=await service.start(account.ext);
    assert.deepEqual(await service.start(account.ext),{id});
    if(previousId){
     assert.equal((await req('/v1/sessions/stop',{id:previousId},account.token)).status,200);
     assert.equal((await service.snapshot(account.ext)).sessionId,id);
     assert.equal((await service.snapshot(account.ext)).armed,true);
    }
    const sample={platform:'Twitch',contentKey:'/rapid_test',twitchAuthenticated:true,live:true,playing:true,visible:true,focused:true,audible:true,seeking:false,position:20};
    await service.heartbeat(account.ext,{id,seq:1,sample});
    now+=duration;
    const final={id,seq:2,sample:{...sample,position:20+duration/1000}};
    assert.equal((await service.heartbeat(account.ext,final)).eligible,true);
    assert.equal((await service.heartbeat(account.ext,final)).duplicate,true);
    assert.equal((await req('/v1/sessions/stop',{id},account.token)).status,200);
    const earned=Math.floor(duration*100*COIN/3_600_000);
    balance+=earned;
    const stopped=(await req('/v1/me',null,account.token)).body;
    assert.equal(stopped.sessionId,id);
    assert.equal(stopped.armed,false);
    assert.equal(stopped.sessionEarnedMicro,earned);
    assert.equal(stopped.balanceMicro,balance);
    assert.equal(stopped.todayMicro,balance);
    const late={...final,seq:3,sample:{...final.sample,position:final.sample.position+1}};
    assert.equal((await req('/v1/sessions/heartbeat',late,account.token)).status,409);
    assert.equal((await service.snapshot(account.ext)).balanceMicro,balance);
    previousId=id;
   }
   const ledger=await db.query("SELECT COUNT(*) AS count,SUM(amount_micro) AS total FROM coin_ledger WHERE user_id=$1 AND type='earning'",[account.ext.user_id]);
   assert.equal(Number(ledger.rows[0].count),4);
   assert.equal(Number(ledger.rows[0].total),balance);
   const first=await service.start(account.ext);
   await service.stop(account.ext,first.id);
   const latest=await service.start(account.ext);
   await service.stop(account.ext,latest.id);
   const stopped=await service.snapshot(account.ext);
   assert.equal(stopped.sessionId,latest.id,'the latest stop is unambiguous when both starts land in the same millisecond');
   assert.equal(stopped.balanceMicro,balance);
  });
  await t.test('mini sessions and extension sessions cannot call each other; preview codes are single-use',async()=>{
   assert.equal((await req('/v1/miniapp/state',null,viewer.token)).status,403);assert.equal((await req('/v1/me',null,viewer.miniToken)).status,403);
   const preview=await service.createPreview(viewer.ext.user_id);await service.consumePreview(preview.code);await assert.rejects(service.consumePreview(preview.code),/устарела/);
   const expired=await service.createPreview(viewer.ext.user_id);now+=61000;await assert.rejects(service.consumePreview(expired.code),/устарела/);
   const fields=new URLSearchParams({auth_date:String(Math.floor(now/1000)),user:JSON.stringify({id:100001})});const check=[...fields].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+'='+v).join('\n');fields.set('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(config.botToken).digest()).update(check).digest('hex'));
   assert.equal((await req('/v1/miniapp/auth',{initData:fields.toString()},'')).status,200);assert.equal((await req('/v1/miniapp/auth',{initData:fields.toString().replace('100001','100099')},'')).status,401);
   config.miniappUrl='https://mini-fixture.example/miniapp/';assert.equal((await fetch(base+'/v1/config',{headers:{Origin:'https://mini-fixture.example'}})).status,200);assert.equal((await fetch(base+'/v1/config',{headers:{Origin:'https://other.example'}})).status,403);config.miniappUrl='';
   assert.equal((await req('/v1/withdrawals',{wallet:'41001234567890'},viewer.token)).status,410);assert.equal((await req('/v1/admin/withdrawal',{})).status,410);
  });
  await t.test('admin fund validation fixes a finite $50 pool and empty or unaffordable opens never charge',async()=>{
   one=await user();two=await user();three=await user();
   assert.equal((await req('/v1/admin/fund',{published:true},one.token)).status,401);
   await assert.rejects(service.configureFund({budgetCents:5001,published:true}),/Некорректные/);
   await assert.rejects(service.configureFund({budgetCents:4999,published:true}),/бюджет/);
   const result=await service.configureFund({published:true});assert.equal(result.count,50);assert.equal(result.totalCents,5000);oldWeek=result.id;
   const state=await service.miniState(one.mini);assert.equal(state.case.remaining,50);assert.deepEqual(state.case.groups.map(g=>g.probability).sort(),[.2,.4,.4]);
   await assert.rejects(service.openCase(one.mini,{requestKey:randomUUID(),version:state.case.version}),/Недостаточно/);assert.equal((await service.miniState(one.mini)).balanceMicro,0);assert.equal((await service.miniState(one.mini)).case.remaining,50);
   const key=randomUUID();await service.grantCoins({userId:one.ext.user_id,coins:1000,requestKey:key});await service.grantCoins({userId:one.ext.user_id,coins:1000,requestKey:key});assert.equal((await service.miniState(one.mini)).balanceMicro,1000*COIN);
  });
  await t.test('replayed concurrent opens charge once; exchanges credit once and retain weekly quota',async()=>{
   const quote=(await service.miniState(one.mini)).case,input={requestKey:randomUUID(),version:quote.version};const [first,replay,observed]=await Promise.all([service.openCase(one.mini,input),service.openCase(one.mini,input),service.miniState(one.mini)]);assert.equal(first.id,replay.id);assert.equal(observed.balanceMicro,observed.case.used?0:1000*COIN);assert.equal(observed.inventory.length,observed.case.used?1:0);
   let state=await service.miniState(one.mini);assert.equal(state.balanceMicro,0);assert.equal(state.case.remaining,49);assert.equal(state.inventory.length,1);
   await assert.rejects(service.openCase(one.mini,{requestKey:randomUUID(),version:state.case.version}),/уже открыт/);await assert.rejects(service.exchange(two.mini,first.id),/не найден/);
   await Promise.all([service.exchange(one.mini,first.id),service.exchange(one.mini,first.id)]);state=await service.miniState(one.mini);assert.equal(state.balanceMicro,first.exchangeMicro);assert.equal(state.inventory[0].state,'exchanged');assert.equal(state.case.used,true);assert.equal(state.case.remaining,49);
   assert.equal((await db.query("SELECT COUNT(*) n FROM coin_ledger WHERE user_id=$1 AND type='skin_exchange'",[one.ext.user_id])).rows[0].n,'1');
   await assert.rejects(service.configureFund({published:true}),/уже используется/);
  });
  await t.test('changed quotes require explicit refresh; competing users cannot oversell stock',async()=>{
   await grant(two);await grant(three);const quote=(await service.miniState(two.mini)).case;
   const results=await Promise.allSettled([service.openCase(two.mini,{requestKey:randomUUID(),version:quote.version}),service.openCase(three.mini,{requestKey:randomUUID(),version:quote.version})]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
   const loser=results[0].status==='rejected'?two:three;assert.equal((await service.miniState(loser.mini)).balanceMicro,1000*COIN);const fresh=(await service.miniState(loser.mini)).case;await service.openCase(loser.mini,{requestKey:randomUUID(),version:fresh.version});
   assert.equal((await service.miniState(one.mini)).case.remaining,47);
   now=weekAt(now).end+1000;await service.configureFund({published:true,groups:[{name:'Last test item',rarity:'rare',count:1,costCents:5000,exchangeCoins:700}]});await grant(two);await grant(three);
   const last=(await service.miniState(two.mini)).case;const race=await Promise.allSettled([service.openCase(two.mini,{requestKey:randomUUID(),version:last.version}),service.openCase(three.mini,{requestKey:randomUUID(),version:last.version})]);assert.equal(race.filter(r=>r.status==='fulfilled').length,1);
   const fund=(await db.query('SELECT * FROM case_periods WHERE id=$1',[last.id])).rows[0];assert.equal(fund.allocated_cents,5000);assert.equal((await service.miniState(two.mini)).case.remaining,0);assert.equal((await service.miniState(two.mini)).inventory.some(i=>i.period===oldWeek),true);
  });
  await t.test('only expired available or exchanged stock rolls over, once, within the next budget',async()=>{
   const target=weekAt(weekAt(now).end).id;await service.configureFund({id:target,published:false,groups:[]});
   const owned=Number((await db.query("SELECT COUNT(*) n FROM case_openings WHERE period_id=$1 AND state='owned'",[oldWeek])).rows[0].n);
   const moved=await service.rolloverFund({sourceId:oldWeek,targetId:target});assert.equal(moved.count,50-owned);assert.equal((await service.rolloverFund({sourceId:oldWeek,targetId:target})).count,0);
   const total=Number((await db.query('SELECT SUM(cost_cents) n FROM case_slots WHERE period_id=$1',[target])).rows[0].n);assert.ok(total<=5000);
   const reserved=(await db.query("SELECT s.id FROM case_slots s JOIN case_openings o ON o.slot_id=s.origin_slot_id WHERE s.period_id=$1 AND o.state='owned'",[target])).rows;assert.equal(reserved.length,0);
   await assert.rejects(service.configureFund({id:target,published:true}),/перенесённые/);
  });
  await t.test('production disables preview and test grants; state survives an idempotent schema init',async()=>{
   config.environment='production';assert.equal((await req('/v1/admin/miniapp-preview',{userId:one.ext.user_id})).status,404);assert.equal((await req('/v1/admin/coins',{userId:one.ext.user_id,coins:1000,requestKey:randomUUID()})).status,404);assert.equal((await req('/v1/miniapp/preview',{code:'bad'},'')).status,404);config.environment='test';
   await db.init('test');assert.equal((await service.miniState(one.mini)).inventory.length,1);assert.equal((await service.snapshot(viewer.ext)).currency,'WATCH_COIN');
  });
  await t.test('admin resets one used weekly limit without changing inventory, balance or fund',async()=>{
   // Exercise upgrading a database that still has the original unconditional constraint.
   await db.query('ALTER TABLE case_openings ADD CONSTRAINT case_openings_user_id_period_id_key UNIQUE(user_id,period_id)');
   await db.init('test');
   now=weekAt(weekAt(now).end).end+1000;
   await service.configureFund({published:true,groups:[{name:'Quota test item',rarity:'common',count:5,costCents:10,exchangeCoins:100}]});
   const target=await user(),other=await user();
   await grant(target);await grant(target);await grant(other);
   const firstInput={requestKey:randomUUID(),version:(await service.miniState(target.mini)).case.version};
   const first=await service.openCase(target.mini,firstInput);
   await service.openCase(other.mini,{requestKey:randomUUID(),version:(await service.miniState(other.mini)).case.version});
   const before=await service.miniState(target.mini);
   const reset={userId:target.ext.user_id,openingId:first.id};
   const path='/v1/admin/case-limit/reset';
   assert.equal((await req(path,reset,target.token)).status,401);
   assert.equal((await req('/v1/admin/overview',null)).body.users.find(user=>user.id===reset.userId).quota_opening_id,first.id);
   assert.deepEqual((await req(path,{...reset,userId:other.ext.user_id})).body,{reset:false});
   assert.deepEqual((await req(path,reset)).body,{reset:true});
   const after=await service.miniState(target.mini);
   assert.equal(after.case.used,false);
   assert.equal(after.case.canOpen,true);
   assert.equal(after.balanceMicro,before.balanceMicro);
   assert.deepEqual(after.inventory,before.inventory);
   assert.equal(after.case.remaining,before.case.remaining);
   assert.equal(after.case.version,before.case.version);
   assert.equal((await service.miniState(other.mini)).case.used,true);
   assert.equal((await service.openCase(target.mini,firstInput)).id,first.id);
   assert.equal((await service.miniState(target.mini)).case.used,false);
   const attempts=await Promise.allSettled([1,2].map(()=>service.openCase(target.mini,{requestKey:randomUUID(),version:after.case.version})));
   assert.equal(attempts.filter(attempt=>attempt.status==='fulfilled').length,1);
   assert.deepEqual((await req(path,reset)).body,{reset:false});
   await db.init('test');
   const latest=await service.miniState(target.mini);
   assert.equal(latest.case.used,true);
   assert.equal(latest.inventory.length,2);
   assert.equal(latest.balanceMicro,0);
   assert.equal(latest.case.remaining,2);
  });
  await t.test('leaving Telegram closes viewing and revokes every existing extension login until a new login',async()=>{
   const account=await user(),telegramId=account.ext.telegram_id;
   const other=await service.devLogin(randomUUID(),telegramId);
   const {id}=await service.start(account.ext);
   const proof={platform:'Twitch',twitchAuthenticated:true,live:true,contentKey:'/stariy_bog',playing:true,visible:true,focused:true,audible:true,seeking:false,position:0};
   await service.heartbeat(account.ext,{id,seq:1,sample:proof});now+=5000;
   await service.heartbeat(account.ext,{id,seq:2,sample:{...proof,position:5}});
   const before=await service.snapshot(account.ext);
   assert.ok(before.sessionEarnedMicro>0);
   const challenge=await service.createChallenge(randomUUID()),code=new URL(challenge.botUrl).searchParams.get('start');
   assert.equal(await service.claim(code,telegramId,'Viewer'),true);
   assert.equal(await service.approve(code,telegramId),true);
   const late=await service.createChallenge(randomUUID()),lateCode=new URL(late.botUrl).searchParams.get('start');
   assert.equal(await service.claim(lateCode,telegramId,'Viewer'),true);
   assert.equal(await service.approve(lateCode,telegramId),true);

   const leftAt=++now;
   ++now;
   const {token:lateToken}=await service.poll(late.id,late.pollToken);
   await service.revokeTelegramAccess(telegramId,leftAt);
   await service.revokeTelegramAccess(telegramId,leftAt);
   for(const token of [account.token,other.token,lateToken]){
    const denied=await req('/v1/me',null,token);
    assert.equal(denied.status,401);
    assert.equal(denied.body.code,'telegram_subscription_required');
   }
   await assert.rejects(service.start(account.ext),{publicCode:'telegram_subscription_required'});
   await assert.rejects(service.poll(challenge.id,challenge.pollToken),{status:410});
   ++now;
   const fresh=await service.devLogin(randomUUID(),telegramId);
   await service.revokeTelegramAccess(telegramId,leftAt);
   const after=await service.snapshot(await service.auth(fresh.token));
   assert.equal(after.balanceMicro,before.balanceMicro);
   assert.equal(after.sessions.find(session=>session.id===id).active,false);
   assert.equal(after.sessions.find(session=>session.id===id).earnedMicro,before.sessionEarnedMicro);
   assert.equal((await service.auth(account.miniToken,'miniapp')).user_id,account.ext.user_id);
  });
 }finally{await new Promise(r=>server.close(r));await db.close();await owner.query(`DROP SCHEMA ${schema} CASCADE`);await owner.end();}
});
