import { readFile, writeFile, chmod, rename, access, mkdir } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
export const root = fileURLToPath(new URL('../', import.meta.url));
export function environmentName(value) {
  if (!['development', 'production'].includes(value)) throw new Error('Choose development or production.');
  return value;
}
export function environmentFile(name, directory = root) {
  return join(directory, 'env', '.env.' + environmentName(name));
}
export async function readEnvironment(name, directory = root) {
  const file = environmentFile(name, directory);
  try { return { ...parseEnv(await readFile(file, 'utf8')) }; }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}
export async function setupEnvironment(name, directory = root) {
  environmentName(name);
  const production = name === 'production', file = environmentFile(name, directory);
  await mkdir(join(directory, 'env'), {recursive:true, mode:0o700});
  try { await access(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const legacyFiles = [join(directory, '.env.' + name), ...(!production ? [join(directory, '.env')] : [])];
    for (const legacyFile of legacyFiles) {
      try { await rename(legacyFile, file); break; }
      catch (legacy) { if (legacy.code !== 'ENOENT') throw legacy; }
    }
  }
  const env = await readEnvironment(name, directory);
  const defaults = {
    APP_ENV: name, API_PUBLIC_URL: production ? '' : 'http://127.0.0.1:3000', API_PORT: production ? '3001' : '3000',
    TELEGRAM_BOT_USERNAME: production ? '' : 'money_drops_dev_bot', TELEGRAM_BOT_TOKEN: '', MINIAPP_PUBLIC_URL: '',
    TELEGRAM_CHANNEL_ID: production ? '' : '@money_drops_app', TELEGRAM_CHANNEL_URL: production ? '' : 'https://t.me/money_drops_app',
    POSTGRES_PORT: '5434', POSTGRES_PASSWORD: randomBytes(24).toString('hex'),
    ADMIN_TOKEN: (!production && env.DEV_ADMIN_TOKEN) || randomBytes(32).toString('base64url'),
    DEV_AUTH_ENABLED: 'false', TRUST_PROXY: production ? 'true' : 'false', ALLOWED_ORIGINS: '', REWARD_MONTHLY_MICRO: '1000000000', BASE_RATE_MICRO: '30000'
  };
  for (const [key, value] of Object.entries(defaults)) if (!env[key]) env[key] = value;
  if (production) delete env.POSTGRES_PORT;
  if (!production) {
    delete env.DEV_ADMIN_TOKEN;
    if (!env.DATABASE_URL) env.DATABASE_URL = `postgresql://money_drops:${env.POSTGRES_PASSWORD}@127.0.0.1:${env.POSTGRES_PORT}/money_drops`;
  }
  // Quote values so $, #, spaces and backslashes survive Node and Compose parsing.
  const quote = value => {
    value=String(value);
    if(/[\r\n]/.test(value))throw new Error('Environment values must be single-line.');
    if(!value.includes("'"))return "'"+value+"'";
    if(!value.includes('"'))return '"'+value+'"';
    throw new Error('Environment values cannot contain both quote styles.');
  };
  await writeFile(file, '# Local secrets. Do not commit or share.\n' + Object.entries(env).map(([key, value]) => key + '=' + quote(value)).join('\n') + '\n', { mode: 0o600 });
  await chmod(file, 0o600);
  return env;
}
export function assertSeparate(production, development) {
  for (const key of ['POSTGRES_PASSWORD', 'ADMIN_TOKEN', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_USERNAME', 'DATABASE_URL', 'API_PORT']) {
    const devValue = key === 'ADMIN_TOKEN' ? development.ADMIN_TOKEN || development.DEV_ADMIN_TOKEN : development[key];
    if (production[key] && devValue && production[key] === devValue) throw new Error(`Production ${key} must differ from development.`);
  }
  if (production.APP_ENV !== 'production') throw new Error('Production APP_ENV must be production.');
}
