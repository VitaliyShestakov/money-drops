import { readEnvironment, environmentName } from './environments.mjs';
import { buildExtension } from './extension.mjs';
try {
  const environment = environmentName(process.argv[2] || 'development');
  const env = await readEnvironment(environment);
  const result = await buildExtension(environment, env.API_PUBLIC_URL || (environment === 'development' ? 'http://127.0.0.1:3000' : ''));
  console.log(result.directory + '\n' + result.archive);
} catch (error) { console.error(error.message); process.exitCode = 1; }
