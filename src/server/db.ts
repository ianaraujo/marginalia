import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { sql } from 'drizzle-orm';
import * as schema from './schema';

if (
  process.env.NODE_ENV === 'production' &&
  !process.env.DATABASE_URL &&
  (!process.env.PGPASSWORD || process.env.PGPASSWORD === 'reader')
)
  throw new Error('Set a production database password');
const options = { onnotice() {} };
const client = process.env.DATABASE_URL
  ? postgres(process.env.DATABASE_URL, options)
  : postgres(options);
export const db = drizzle(client, { schema });
export async function init() {
  await db.execute(sql`create extension if not exists vector`);
  await migrate(db, { migrationsFolder: 'drizzle' });
}
export class Problem extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
