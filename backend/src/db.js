import pg from 'pg';
import { readFile } from 'node:fs/promises';
export function database(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 8, connectionTimeoutMillis: 5000 });
  return {
    query: (...args) => pool.query(...args),
    async init(environment = 'test') {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(71493201)');
        await client.query("CREATE TABLE IF NOT EXISTS deployment_environment (id integer PRIMARY KEY CHECK(id=1), environment text NOT NULL CHECK(environment IN ('development','test','production')))");
        const current = (await client.query('SELECT environment FROM deployment_environment WHERE id=1')).rows[0];
        if (current && current.environment !== environment) throw new Error(`Database belongs to ${current.environment}; refusing ${environment} startup.`);
        if (!current && environment === 'production' && (await client.query("SELECT to_regclass('users') AS existing")).rows[0].existing) throw new Error('Refusing to adopt an unlabelled existing database as production.');
        await client.query('INSERT INTO deployment_environment(id,environment) VALUES(1,$1) ON CONFLICT(id) DO NOTHING', [environment]);
        await client.query(await readFile(new URL('./schema.sql', import.meta.url), 'utf8'));
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        // One lock serializes ledger changes across API calls, the bot and scheduler.
        await client.query('SELECT pg_advisory_xact_lock(71493201)');
        const result = await fn(client);
        await client.query('COMMIT'); return result;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      finally { client.release(); }
    },
    close: () => pool.end()
  };
}
