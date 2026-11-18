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
 async function beat(extra={}){return service.heartbeat(viewer.ext,{id:session,seq:++seq,sample:{platform:'Twitch',live:true,contentKey:'/stariy_bog',playing:true,visible:true,focused:true,audible:true,seeking:false,position,...extra}});}
 try{
  await t.test('legacy rubles stay archived; watch coins start at zero and use fixed multiplied rates',async()=>{
   viewer=await user();await db.query('UPDATE users SET balance_micro=12480000 WHERE id=$1',[viewer.ext.user_id]);
   const legacy=randomUUID();await db.query('INSERT INTO watch_sessions(id,user_id,installation_id,created_at,earned_micro) VALUES($1,$2,$3,$4,9999999)',[legacy,viewer.ext.user_id,viewer.ext.installation_id,now]);
   assert.equal((await service.snapshot(viewer.ext)).balanceMicro,0);session=(await service.start(viewer.ext)).id;assert.equal((await db.query('SELECT active FROM watch_sessions WHERE id=$1',[legacy])).rows[0].active,false);
   await beat();now+=5000;position+=5;await beat();let state=await service.snapshot(viewer.ext);assert.equal(state.balanceMicro,138888);assert.equal(state.serverRateMicro,100*COIN);
   await service.saveChannel({channel:'stariy_bog',multiplier:1.5,enabled:true});await service.grantPlan(viewer.ext.user_id,'boost');await beat();now+=5000;position+=5;await beat();state=await service.snapshot(viewer.ext);assert.equal(state.serverRateMicro,300*COIN);assert.equal(state.channelKey,'stariy_bog');assert.equal(state.balanceMicro,555555);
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
   now+=1_000;
   await service.start(distinct.ext);
   assert.deepEqual((await service.snapshot(distinct.ext)).sessionEvents,[{kind:'started',at:now},{kind:'stopped',at:stopped}]);
   await service.stop(distinct.ext);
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
 }finally{await new Promise(r=>server.close(r));await db.close();await owner.query(`DROP SCHEMA ${schema} CASCADE`);await owner.end();}
});
