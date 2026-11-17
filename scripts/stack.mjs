import { access } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { delimiter, dirname, join } from 'node:path';
import { root, environmentName, environmentFile, readEnvironment, setupEnvironment, assertSeparate } from './environments.mjs';
import { configFromEnv } from '../backend/src/config.js';
export async function stack(name, action = 'status') {
  environmentName(name);
  const production = name === 'production', short = production ? 'prod' : 'dev';
  if (action === 'setup') {
    await setupEnvironment(name);
    console.log(`${short}: env/.env.${name} prepared; secrets were not printed.`);
    return;
  }
  const commands = { up: ['up', '--build', '-d', '--wait'], down: ['down'], status: ['ps'], logs: ['logs', '--tail', '80', '-f'], config: ['config', '--quiet'] };
  if (!commands[action]) throw new Error('Use setup, up, down, status, logs or config.');
  const env = await readEnvironment(name);
  if (!env.POSTGRES_PASSWORD || !env.ADMIN_TOKEN) throw new Error(`Run npm run ${short}:setup first.`);
  if (action === 'up' || action === 'config') {
    if (env.APP_ENV !== name) throw new Error(`APP_ENV must be ${name} in env/.env.${name}.`);
    if (production) assertSeparate(env, await readEnvironment('development'));
    // Compose provides the internal database URL; the host URL is only used by dev tests.
    configFromEnv({ ...env, DATABASE_URL: production ? `postgresql://money_drops:${env.POSTGRES_PASSWORD}@postgres:5432/money_drops` : env.DATABASE_URL });
  }
  const candidates = [process.env.MONEY_DROPS_DOCKER, '/Applications/Docker.app/Contents/Resources/bin/docker', ...String(process.env.PATH || '').split(delimiter).map(p => p + '/docker')].filter(Boolean);
  let docker;
  for (const path of candidates) { try { await access(path); docker = path; break; } catch {} }
  if (!docker) throw new Error('Docker not found. Install and start Docker Desktop.');
  const args = ['compose', '--project-directory', root, '--env-file', environmentFile(name), '--project-name', 'money-drops-' + short, '-f', join(root, production ? 'compose.production.yaml' : 'compose.yaml'), ...commands[action]];
  // File values take precedence over a terminal's env: a dev shell cannot override prod secrets.
  const child = spawn(docker, args, { cwd: root, env: { ...process.env, ...env, PATH: dirname(docker) + delimiter + process.env.PATH }, stdio: 'inherit' });
  await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(new Error(`Docker ${short} ${action} failed (${code}).`))); });
}
