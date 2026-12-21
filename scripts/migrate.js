// Crea (o aggiorna) lo schema del database. Rieseguibile senza rischi.
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined });
  await pool.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));
  console.log('Schema del database aggiornato.');
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
