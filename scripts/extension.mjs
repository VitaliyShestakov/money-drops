import { cp, mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { publicApiUrl } from '../backend/src/config.js';
import { root, environmentName } from './environments.mjs';
export async function buildExtension(environment, apiUrl, output = join(root, 'release')) {
  environmentName(environment);
  const production = environment === 'production', short = production ? 'prod' : 'dev';
  const api = publicApiUrl(apiUrl, production);
  const staging = await mkdtemp(join(tmpdir(), 'money-drops-package-'));
  const directory = join(output, short), archive = join(output, 'money-drops-' + short + '.zip');
  try {
    for (const entry of ['popup.html', 'styles.css', 'app.js', 'model.js', 'background.js', 'toolbar.js', 'content.js', 'client.js', 'assets']) await cp(join(root, entry), join(staging, entry), { recursive: true });
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    manifest.name = production ? 'Money Drops' : 'Money Drops · Dev';
    manifest.action.default_title = manifest.name;
    manifest.description = production ? 'Money Drops · Twitch и YouTube. Тестовые монеты за подтверждённый просмотр.' : 'Money Drops · локальный dev-стенд с монетами просмотра';
    manifest.host_permissions = manifest.host_permissions.filter(origin => !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(origin));
    manifest.host_permissions.push(new URL(api).origin + '/*');
    await writeFile(join(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await writeFile(join(staging, 'runtime-config.js'), `export const API_URL = ${JSON.stringify(api)};\nexport const BUILD_ENV = ${JSON.stringify(environment)};\n`);
    await writeFile(join(staging, 'README.md'), `# ${manifest.name}\n\nEnvironment: ${environment}\nAPI: ${api}\n\nLoad this folder in chrome://extensions (Developer mode → Load unpacked).\nWatch coins are test-only and have no cash value. Cases live in the separate Telegram Mini App, whose test items cannot be delivered or sold for money. No payments or cash withdrawals.\n`);
    await mkdir(output, { recursive: true });
    await rm(directory, { recursive: true, force: true });
    await cp(staging, directory, { recursive: true });
    await rm(archive, { force: true });
    execFileSync('/usr/bin/zip', ['-q', '-r', archive, '.'], { cwd: staging });
    return { archive, directory, api, environment };
  } finally { await rm(staging, { recursive: true, force: true }); }
}
