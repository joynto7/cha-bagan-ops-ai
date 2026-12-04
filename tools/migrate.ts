/** Applies pending SQL migrations: `npm run db:migrate` (reads DATABASE_URL from the env or .env). */
import { createDb, migrate } from "../src/adapters/postgres/db.js";

const url = process.env["DATABASE_URL"];
if (!url) throw new Error("DATABASE_URL is not set (copy .env.example to .env)");
const db = createDb(url);
try {
  const applied = await migrate(db);
  console.log(applied.length ? `applied ${applied.join(", ")}` : "database is up to date");
} finally {
  await db.end();
}
