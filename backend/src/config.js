export function publicApiUrl(value, production = false) {
  let url;
  try { url = new URL(value); } catch { throw new Error('API_PUBLIC_URL must be an absolute URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('API_PUBLIC_URL must be an HTTP(S) origin without credentials or path.');
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (production && (url.protocol !== 'https:' || host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host) || host === '0.0.0.0')) throw new Error('Production API_PUBLIC_URL requires a public HTTPS origin.');
  return url.origin;
}

function requiredTelegramChannels(env, production) {
  const value = (env.TELEGRAM_REQUIRED_CHANNELS || '').trim();
  if (!value) {
    if (production && (!env.TELEGRAM_CHANNEL_ID || !env.TELEGRAM_CHANNEL_URL)) {
      throw new Error('Production Telegram channel settings are required.');
    }
    return [{
      id: env.TELEGRAM_CHANNEL_ID || '@money_drops_app',
      url: env.TELEGRAM_CHANNEL_URL || 'https://t.me/money_drops_app',
      title: 'Канал MoneyDrops',
    }];
  }

  let channels;
  try { channels = JSON.parse(value); }
  catch { throw new Error('TELEGRAM_REQUIRED_CHANNELS must be a JSON array.'); }
  if (!Array.isArray(channels) || channels.length === 0) {
    throw new Error('TELEGRAM_REQUIRED_CHANNELS must contain at least one channel.');
  }
  const ids = new Set();
  return channels.map((channel, index) => {
    const id = typeof channel?.id === 'string' ? channel.id.trim()
      : Number.isSafeInteger(channel?.id) ? String(channel.id) : '';
    const url = typeof channel?.url === 'string' ? channel.url.trim() : '';
    const title = typeof channel?.title === 'string' ? channel.title.trim() : '';
    if (!/^(@[a-zA-Z0-9_]+|-[1-9][0-9]*)$/.test(id) ||
        !/^https:\/\/t\.me\/(?:[a-zA-Z0-9_]+|(?:\+|joinchat\/)[a-zA-Z0-9_-]+)\/?$/.test(url)) {
      throw new Error(`Invalid ID or invite URL in TELEGRAM_REQUIRED_CHANNELS entry ${index + 1}.`);
    }
    const key = id.toLowerCase();
    if (ids.has(key)) throw new Error('TELEGRAM_REQUIRED_CHANNELS contains a duplicate channel ID.');
    ids.add(key);
    return { id, url, title: title || (id.startsWith('@') ? id : `Канал ${index + 1}`) };
  });
}

export function configFromEnv(env = process.env) {
  const environment = env.APP_ENV || 'development';
  if (!['development', 'test', 'production'].includes(environment)) throw new Error('Invalid APP_ENV.');
  const production = environment === 'production';
  const positive = (key, fallback) => {
    const value = Number(env[key] || fallback);
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid configuration: ${key}`);
    return value;
  };
  const adminToken = env.ADMIN_TOKEN || (!production ? env.DEV_ADMIN_TOKEN : '') || '';
  const allowedOrigins = (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  for (const origin of allowedOrigins) {
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin) && publicApiUrl(origin, production) !== origin) throw new Error('ALLOWED_ORIGINS must contain exact origins.');
  }
  const apiPublicUrl = publicApiUrl(env.API_PUBLIC_URL || 'http://127.0.0.1:3000', production);
  if (production) {
    if (env.DEV_AUTH_ENABLED && env.DEV_AUTH_ENABLED !== 'false') throw new Error('DEV_AUTH_ENABLED must be false in production.');
    if (adminToken.length < 32) throw new Error('Production requires a separate ADMIN_TOKEN (32+ characters).');
    if (!env.DATABASE_URL) throw new Error('Production DATABASE_URL is required.');
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_BOT_USERNAME || env.TELEGRAM_BOT_USERNAME === 'money_drops_dev_bot') throw new Error('Production requires a separate Telegram bot and token.');
    if (!allowedOrigins.some(origin => /^chrome-extension:\/\/[a-p]{32}$/.test(origin))) throw new Error('Production ALLOWED_ORIGINS must include the production extension origin.');
  }
  const requiredChannels = requiredTelegramChannels(env, production);
  let miniappUrl=env.MINIAPP_PUBLIC_URL||'';
  if(miniappUrl){const parsed=new URL(miniappUrl);if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.search||parsed.hash)throw new Error('MINIAPP_PUBLIC_URL requires an HTTPS URL without credentials, query or fragment.');publicApiUrl(parsed.origin,production);miniappUrl=parsed.href;}
  return {
    miniappUrl,environment, apiPublicUrl, allowedOrigins, trustProxy: env.TRUST_PROXY==='true', money: 'test_only',
    host: env.API_HOST || '127.0.0.1', port: positive('API_PORT', 3000),
    databaseUrl: env.DATABASE_URL, adminToken,
    devAuth: !production && env.DEV_AUTH_ENABLED === 'true', monthlyMicro: positive('REWARD_MONTHLY_MICRO', 1_000_000_000),
    baseRateMicro: positive('BASE_RATE_MICRO', 30_000),
    botUsername: env.TELEGRAM_BOT_USERNAME || 'money_drops_dev_bot', botToken: env.TELEGRAM_BOT_TOKEN || '',
    requiredChannels, channelId: requiredChannels[0].id, channelUrl: requiredChannels[0].url,
    sessionTtlMs: 15_000, authTtlMs: 5 * 60_000
  };
}
