import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { setupEnvironment, readEnvironment, assertSeparate } from '../scripts/environments.mjs';
import { buildExtension } from '../scripts/extension.mjs';
test('setup preserves legacy dev credentials and generates independent idempotent prod secrets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'md-environments-'));
  try{
    await writeFile(join(dir,'.env'),"POSTGRES_PASSWORD=legacy-fixture-password\nDEV_ADMIN_TOKEN=legacy-fixture-admin-key\nTELEGRAM_BOT_TOKEN=legacy-fixture-bot-token\n");
    const dev=await setupEnvironment('development',dir),prod=await setupEnvironment('production',dir);
    assert.equal(dev.ADMIN_TOKEN,'legacy-fixture-admin-key');assert.equal(dev.POSTGRES_PASSWORD,'legacy-fixture-password');assert.equal(dev.TELEGRAM_BOT_TOKEN,'legacy-fixture-bot-token');
    assert.equal(prod.TELEGRAM_BOT_TOKEN,'');assert.notEqual(prod.ADMIN_TOKEN,dev.ADMIN_TOKEN);assert.notEqual(prod.POSTGRES_PASSWORD,dev.POSTGRES_PASSWORD);
    assert.equal(prod.API_PORT,'3001');assert.equal(dev.API_PORT,'3000');assertSeparate(prod,dev);
    assert.deepEqual(await setupEnvironment('production',dir),prod);assert.deepEqual(await readEnvironment('development',dir),dev);
    assert.equal((await stat(join(dir,'env','.env.production'))).mode&0o777,0o600);assert.equal((await readdir(dir)).includes('.env'),false);
    assert.equal((await readdir(dir)).some(name=>name.startsWith('.env')),false);
    for(const key of ['ADMIN_TOKEN','POSTGRES_PASSWORD','TELEGRAM_BOT_TOKEN','TELEGRAM_BOT_USERNAME','API_PORT'])assert.throws(()=>assertSeparate({...prod,[key]:dev[key]},dev));
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('dev and prod extension artifacts have isolated identity, API permissions and no backend or secrets',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'md-builds-'));
  try{
    for(const env of ['development','production']){
      const api=env==='production'?'https://api.money-drops.example':'http://127.0.0.1:3000';
      const build=await buildExtension(env,api,dir),manifest=JSON.parse(await readFile(join(build.directory,'manifest.json'),'utf8'));
      assert.equal(manifest.name,env==='production'?'Money Drops':'Money Drops · Dev');
      assert.ok(manifest.host_permissions.includes(api+'/*'));
      assert.ok(manifest.content_scripts.every(script=>script.matches.every(match=>/^https:\/\/(?:www\.)?twitch\.tv\/\*$/.test(match))));
      assert.ok(manifest.host_permissions.every(origin=>origin===api+'/*'||/^https:\/\/(?:www\.)?twitch\.tv\/\*$/.test(origin)));
      if(env==='production')assert.ok(manifest.host_permissions.every(origin=>!origin.includes('localhost')&&!origin.includes('127.0.0.1')));
      const runtime=await readFile(join(build.directory,'runtime-config.js'),'utf8');assert.ok(runtime.includes(JSON.stringify(env)));assert.ok(runtime.includes(api));
      const files=execFileSync('/usr/bin/unzip',['-Z1',build.archive],{encoding:'utf8'}).trim().split('\n');
      assert.ok(!files.some(file=>file.startsWith('.env')||file.startsWith('env/')||file.startsWith('backend/')||file.includes('node_modules')||file.includes('miniapp')));
    }
    await assert.rejects(buildExtension('production','http://127.0.0.1:3000',dir));
  }finally{await rm(dir,{recursive:true,force:true});}
});
test('prod client ignores a demo URL',async()=>{
  const source=(await readFile(new URL('../client.js',import.meta.url),'utf8')).replace("import { API_URL, BUILD_ENV } from './runtime-config.js';", "const API_URL='https://api.money-drops.example', BUILD_ENV='production';");
  const previous=globalThis.location;
  globalThis.location={protocol:'chrome-extension:',href:'chrome-extension://'+'a'.repeat(32)+'/popup.html?mode=demo'};
  try{
    const client=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
    assert.equal(await client.environment(),'production');
  }finally{if(previous===undefined)delete globalThis.location;else globalThis.location=previous;}
});

test('opening the normal dev popup clears the old demo preference and still allows an explicit demo preview', async () => {
  const source = (await readFile(new URL('../client.js', import.meta.url), 'utf8'))
    .replace("import { API_URL, BUILD_ENV } from './runtime-config.js';", "const API_URL='http://127.0.0.1:3000', BUILD_ENV='development';");
  const previousLocation = globalThis.location, previousChrome = globalThis.chrome;
  const url = `chrome-extension://${'a'.repeat(32)}/popup.html`;
  const storage = { 'money-drops-environment': 'demo', 'money-drops-coins-demo-v2': { balanceMicro: 100 } };
  globalThis.location = { protocol: 'chrome-extension:', href: `${url}?mode=demo` };
  delete globalThis.chrome;
  try {
    const client = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
    globalThis.chrome = { storage: { local: {
      get: async key => ({ [key]: storage[key] }),
      remove: async key => { delete storage[key]; },
    } } };
    assert.equal(await client.environment(), 'demo');
    assert.equal(storage['money-drops-environment'], 'demo');
    globalThis.location.href = url;
    assert.equal(await client.environment(), 'development');
    assert.equal(storage['money-drops-environment'], undefined);
    storage['money-drops-environment'] = 'demo';
    globalThis.location.href = `${url}?mode=dev`;
    assert.equal(await client.environment(), 'development');
    assert.equal(storage['money-drops-environment'], undefined);
    assert.equal(storage['money-drops-coins-demo-v2'].balanceMicro, 100);
  } finally {
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  }
});
