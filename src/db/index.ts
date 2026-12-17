import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool as PgPool } from 'pg';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: PgPool | undefined;
  var _postgresDb: NodePgDatabase<typeof schema> | undefined;
}

export function isCloudSqlConfigured(): boolean {
  return Boolean(
    process.env['SQL_HOST'] &&
      process.env['SQL_USER'] &&
      process.env['SQL_PASSWORD'] &&
      process.env['SQL_DB_NAME'],
  );
}

export async function createPool(): Promise<PgPool> {
  if (!global._postgresPool) {
    const pgModule = await import('pg');
    const PoolCtor = pgModule.Pool ?? pgModule.default?.Pool;
    if (!PoolCtor) {
      throw new Error('PostgreSQL Pool constructor is unavailable.');
    }
    global._postgresPool = new PoolCtor({
      host: process.env['SQL_HOST'],
      user: process.env['SQL_USER'],
      password: process.env['SQL_PASSWORD'],
      database: process.env['SQL_DB_NAME'],
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
}

export async function getDb(): Promise<NodePgDatabase<typeof schema>> {
  if (!global._postgresDb) {
    const [{ drizzle }, pool] = await Promise.all([
      import('drizzle-orm/node-postgres'),
      createPool(),
    ]);
    global._postgresDb = drizzle(pool, { schema });
  }
  return global._postgresDb;
}
