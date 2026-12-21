// Salva tutte le domande del database in backup/domande.csv.
// Viene eseguito a ogni avvio del server; si può lanciare anche a mano: npm run export
const fs = require('fs/promises');
const path = require('path');

const OUT_DIR = path.join(__dirname, '..', 'backup');
const OUT_FILE = path.join(OUT_DIR, 'domande.csv');

const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

async function exportQuestions(pool) {
  const { rows } = await pool.query(
    `SELECT c.nome, d.punteggio, d.testo, d.risposta
     FROM domande d JOIN categorie c ON c.id = d.categoria_id
     ORDER BY c.nome, d.punteggio, d.id`);
  const header = ['categoria', 'punteggio', 'domanda', 'risposta'];
  const lines = [header.join(',')].concat(
    rows.map((r) => [r.nome, r.punteggio, r.testo, r.risposta].map(cell).join(',')));
  await fs.mkdir(OUT_DIR, { recursive: true });
  // BOM iniziale: Excel apre correttamente le lettere accentate.
  await fs.writeFile(OUT_FILE, '\uFEFF' + lines.join('\r\n') + '\r\n', 'utf8');
  return { count: rows.length, file: OUT_FILE };
}

module.exports = { exportQuestions };

if (require.main === module) {
  const { Pool } = require('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined });
  exportQuestions(pool)
    .then(({ count, file }) => console.log(`Salvate ${count} domande in ${file}`))
    .catch((e) => { console.error(e); process.exitCode = 1; })
    .finally(() => pool.end());
}
