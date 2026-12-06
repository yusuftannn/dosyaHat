import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import pg from 'pg'
import { runner } from 'node-pg-migrate'

export async function migrate(databaseUrl: string) {
  await runner({
    databaseUrl,
    dir: resolve('backend/migrations'),
    migrationsTable: 'schema_migrations',
    direction: 'up',
    singleTransaction: true,
    log: () => {},
  })
}

export async function seed(client: pg.Client) {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? 'development')) {
    throw new Error('Seed yalnızca development veya test ortamında çalışabilir.')
  }
  const sql = await readFile('backend/sql/seed.sql', 'utf8')
  await client.query('BEGIN')
  try {
    await client.query(sql)
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
}
