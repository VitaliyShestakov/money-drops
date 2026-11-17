import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { database } from '../src/db.js';
import { Service } from '../src/service.js';
import { createApi } from '../src/http.js';
import { configFromEnv } from '../src/config.js';
import { Telegram } from '../src/telegram.js';

const connection=process.env.DATABASE_URL;
test('PostgreSQL + HTTP: pairing, server-only accrual, replay, budget, plans and withdrawals', {skip:!connection?'Set DATABASE_URL to run real PostgreSQL integration tests':false}, async t=>{
  const owner=new pg.Pool({connectionString:connection});
  const schema='md_test_'+randomUUID().replaceAll('-','');
  await owner.query(`CREATE SCHEMA ${schema}`);
  const url=new URL(connection);url.searchParams.set('options','-c search_path='+schema);
  const db=database(url.toString());await db.init();
  let now=Date.now();
  const config={...configFromEnv({}),adminToken:'integration-only-admin-key-32-characters',devAuth:true,monthlyMicro:1_000_000_000,baseRateMicro:30_000};
  const service=new Service(db,config,()=>now);
  const server=createApi(service,{status:'ready'});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(path,body,bearer,method)=>{
    const response=await fetch(base+path,{method:method||(body?'POST':'GET'),headers:{'Content-Type':'application/json',...(bearer?{Authorization:'Bearer '+bearer}:{})},...(body?{body:JSON.stringify(body)}:{})});
    return {status:response.status,body:await response.json()};
  };
  try{
    await t.test('public routes expose configuration, never credentials; protected routes reject missing auth',async()=>{
      const health=await request('/health');assert.equal(health.status,200);
      const config=await request('/v1/config');assert.equal(config.body.money,'test_only');assert.equal(JSON.stringify(config).includes('adminToken'),false);
      assert.equal((await request('/v1/me')).status,401);
      assert.equal((await request('/v1/admin/overview')).status,401);
      assert.equal((await request('/v1/dev/login',{installationId:randomUUID()})).status,401);
      const foreign=await fetch(base+'/v1/config',{headers:{Origin:'https://untrusted.example'}});assert.equal(foreign.status,403);
      assert.equal((await request('/v1/auth/start',{installationId:'bad'})).status,400);
    });
    let token,userId,auth;
    await t.test('Telegram pairing is bound to its first user, requires approval and can only be consumed once',async()=>{
      const start=await request('/v1/auth/start',{installationId:randomUUID()});assert.equal(start.status,201);
      const challenge=start.body,code=new URL(challenge.botUrl).searchParams.get('start');
      assert.equal((await request('/v1/auth/poll',{id:challenge.id,pollToken:'wrong'})).status,410);
      assert.equal((await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken})).body.status,'pending');
      assert.ok(await service.claim(code,10001,'Test viewer'));
      assert.equal(await service.claim(code,10002,'Other viewer'),false);
      assert.equal(await service.approve(code,10002),false);
      assert.equal((await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken})).body.status,'channel');
      assert.ok(await service.approve(code,10001));
      const ready=await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken});assert.equal(ready.body.status,'ready');
      token=ready.body.token;userId=ready.body.userId;auth=await service.auth(token);
      assert.equal((await request('/v1/auth/poll',{id:challenge.id,pollToken:challenge.pollToken})).status,410);
      const snapshot=(await request('/v1/me',undefined,token)).body;assert.equal(snapshot.balanceMicro,0);assert.equal(snapshot.plan,'free');
    });
    let session,seq=0;
    const sample={platform:'Twitch',contentKey:'/test',position:0,playing:true,visible:true,focused:true,audible:true,seeking:false};
    const heartbeat=async(extra={})=>request('/v1/sessions/heartbeat',{id:session,seq:++seq,sample:{...sample,...extra}},token);
    await t.test('only server-measured playback earns; duplicates, muted playback and seek jumps do not',async()=>{
      session=(await request('/v1/sessions/start',{},token)).body.id;
      await heartbeat();now+=5000;sample.position+=5;await heartbeat();
      const first=(await request('/v1/me',undefined,token)).body;assert.ok(first.balanceMicro>0);assert.ok(first.balanceMicro<1000);
      await request('/v1/sessions/heartbeat',{id:session,seq,sample},token);
      assert.equal((await request('/v1/me',undefined,token)).body.balanceMicro,first.balanceMicro);
      now+=5000;sample.position+=5;await heartbeat({audible:false});
      assert.equal((await request('/v1/me',undefined,token)).body.balanceMicro,first.balanceMicro);
      now+=5000;sample.position+=5;await heartbeat();
      const beforeSeek=(await request('/v1/me',undefined,token)).body.balanceMicro;
      now+=5000;sample.position+=9000;await heartbeat();
      assert.equal((await request('/v1/me',undefined,token)).body.balanceMicro,beforeSeek);
      now+=60_001;await db.transaction(c=>service.settle(c,now));
      assert.equal((await request('/v1/me',undefined,token)).body.balanceMicro,beforeSeek);
    });
    await t.test('a second installation cannot concurrently claim the same account session',async()=>{
      session=(await request('/v1/sessions/start',{},token)).body.id;
      const other=await service.devLogin(randomUUID(),'10001');
      assert.equal((await request('/v1/sessions/start',{},other.token)).status,409);
      await request('/v1/sessions/stop',{},token);
      assert.equal((await request('/v1/sessions/start',{},other.token)).status,200);
      await service.stop(await service.auth(other.token));
    });
    await t.test('only an admin grants Boost and pre-upgrade money stays intact',async()=>{
      assert.equal((await request('/v1/admin/plan',{userId,plan:'boost'},token)).status,401);
      session=(await request('/v1/sessions/start',{},token)).body.id;seq=0;
      await heartbeat();now+=5000;sample.position+=5;
      await db.query('UPDATE reward_clock SET last_at=$1 WHERE id=1',[now]);
      await heartbeat();
      const before=(await request('/v1/me',undefined,token)).body.balanceMicro;
      const granted=await request('/v1/admin/plan',{userId,plan:'boost'},config.adminToken);assert.equal(granted.status,200);
      const next=(await request('/v1/me',undefined,token)).body;assert.equal(next.plan,'boost');assert.equal(next.balanceMicro,before);assert.ok(next.serverRateMicro>0);
      now+=1000;
      const committed=(await request('/v1/me',undefined,token)).body;
      assert.equal(committed.balanceMicro-before,41,'pending pre-upgrade seconds retain their original rate');
      const limited=(await db.query('SELECT * FROM reward_periods')).rows[0];
      await db.query('UPDATE reward_periods SET allocated_micro=budget_micro-1 WHERE id=$1',[limited.id]);
      session=(await request('/v1/sessions/start',{},token)).body.id;seq=0;
      await heartbeat();now+=5000;sample.position+=5;await heartbeat();
      const period=(await db.query('SELECT * FROM reward_periods WHERE id=$1',[limited.id])).rows[0];
      assert.ok(Number(period.allocated_micro)<=Number(period.budget_micro));
    });
    await t.test('withdrawals reserve money atomically, are idempotent, and rejection releases it once',async()=>{
      await service.stop(auth);
      // Explicit test fixture: not an API that a user can invoke.
      await db.query('UPDATE users SET balance_micro=12000000 WHERE id=$1',[userId]);
      const requestKey=randomUUID(),body={wallet:'41001234567890',requestKey};
      const results=await Promise.all([request('/v1/withdrawals',body,token),request('/v1/withdrawals',body,token)]);
      assert.ok(results.every(r=>r.status===201));assert.equal(results[0].body.id,results[1].body.id);
      const snapshot=(await request('/v1/me',undefined,token)).body;assert.equal(snapshot.balanceMicro,0);assert.equal(snapshot.reservedMicro,12000000);
      const id=results[0].body.id;
      await request('/v1/admin/withdrawal',{id,status:'rejected'},config.adminToken);
      await request('/v1/admin/withdrawal',{id,status:'rejected'},config.adminToken);
      const refunded=(await request('/v1/me',undefined,token)).body;assert.equal(refunded.balanceMicro,12000000);assert.equal(refunded.reservedMicro,0);assert.equal(refunded.history.find(row=>row.id===id).status,'rejected');
    });
    await t.test('Telegram callback checks membership before approving a challenge',async()=>{
      const bot=new Telegram({...config,botToken:'test-token'},service);
      const started=await service.createChallenge(randomUUID());const code=new URL(started.botUrl).searchParams.get('start');await service.claim(code,10003,'Bot tester');
      let membership=false;
      bot.call=async method=>method==='getChatMember'?{status:membership?'member':'left'}:{};
      const callback={callback_query:{id:'callback',data:'verify:'+code,from:{id:10003}}};
      await bot.handle(callback);assert.equal((await service.poll(started.id,started.pollToken)).status,'channel');
      membership=true;await bot.handle(callback);assert.equal((await service.poll(started.id,started.pollToken)).status,'ready');
    });
    await t.test('production isolates its database, credentials, origins and dev routes',async()=>{
      await assert.rejects(db.init('production'),/Database belongs to test/);
      const prodSchema='md_prod_test_'+randomUUID().replaceAll('-','');
      await owner.query(`CREATE SCHEMA ${prodSchema}`);
      const prodUrl=new URL(connection);prodUrl.searchParams.set('options','-c search_path='+prodSchema);
      const prodDb=database(prodUrl.toString());let prodServer;
      try{
        await prodDb.init('production');await assert.rejects(prodDb.init('development'),/Database belongs to production/);
        const origin='chrome-extension://'+'a'.repeat(32);
        const prodConfig=configFromEnv({APP_ENV:'production',API_PUBLIC_URL:'https://api.money-drops.example',DATABASE_URL:prodUrl.toString(),ADMIN_TOKEN:'separate-production-fixture-key-32-characters',TELEGRAM_BOT_TOKEN:'fixture-only-no-network',TELEGRAM_BOT_USERNAME:'money_drops_bot',TELEGRAM_CHANNEL_ID:'@money_drops_app',TELEGRAM_CHANNEL_URL:'https://t.me/money_drops_app',ALLOWED_ORIGINS:origin});
        prodServer=createApi(new Service(prodDb,prodConfig),{status:'ready'});
        await new Promise(resolve=>prodServer.listen(0,'127.0.0.1',resolve));
        const base='http://127.0.0.1:'+prodServer.address().port;
        const health=await fetch(base+'/health');assert.equal((await health.json()).environment,'production');assert.equal(health.headers.get('X-Money-Drops-Environment'),'production');
        assert.equal((await fetch(base+'/v1/config',{headers:{Origin:origin}})).status,200);
        assert.equal((await fetch(base+'/v1/config',{headers:{Origin:prodConfig.apiPublicUrl}})).status,200);
        for(const foreign of ['http://localhost:8012','chrome-extension://'+'b'.repeat(32),'https://untrusted.example'])assert.equal((await fetch(base+'/v1/config',{headers:{Origin:foreign}})).status,403);
        assert.equal((await fetch(base+'/v1/dev/login',{method:'POST',headers:{Authorization:'Bearer '+prodConfig.adminToken}})).status,404);
        assert.equal((await fetch(base+'/v1/admin/overview',{headers:{Authorization:'Bearer '+config.adminToken}})).status,401);
        assert.equal((await fetch(base+'/v1/admin/overview',{headers:{Authorization:'Bearer '+prodConfig.adminToken}})).status,200);
        assert.equal((await fetch(base+'/v1/me',{headers:{Authorization:'Bearer '+token}})).status,401);
        assert.equal(Number((await prodDb.query('SELECT count(*) AS count FROM users')).rows[0].count),0);
      }finally{
        if(prodServer)await new Promise(resolve=>prodServer.close(resolve));await prodDb.close();await owner.query(`DROP SCHEMA ${prodSchema} CASCADE`);
      }
    });
    await t.test('database state survives a fresh pool and logout invalidates the bearer token',async()=>{
      const second=database(url.toString());try{assert.equal(Number((await second.query('SELECT balance_micro FROM users WHERE id=$1',[userId])).rows[0].balance_micro),12000000);}finally{await second.close();}
      await request('/v1/logout',{},token);assert.equal((await request('/v1/me',undefined,token)).status,401);
    });
  }finally{await new Promise(resolve=>server.close(resolve));await db.close();await owner.query(`DROP SCHEMA ${schema} CASCADE`);await owner.end();}
});
