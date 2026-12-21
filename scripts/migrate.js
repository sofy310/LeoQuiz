// Crea lo schema e, se il database è vuoto, importa domande.json.
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined });
  await pool.query(fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8'));

  const { rows } = await pool.query('SELECT count(*)::int AS n FROM domande');
  if (rows[0].n > 0) {
    console.log(`Database già popolato (${rows[0].n} domande): import saltato.`);
  } else {
    const json = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'domande.json'), 'utf8'));
    let count = 0;
    for (const cat of json.categorie) {
      const r = await pool.query(
        'INSERT INTO categorie (nome) VALUES ($1) ON CONFLICT (nome) DO UPDATE SET nome = EXCLUDED.nome RETURNING id', [cat.nome]);
      for (const q of cat.domande) {
        await pool.query(
          'INSERT INTO domande (categoria_id, testo, risposta, punteggio, fonte) VALUES ($1,$2,$3,$4,$5)',
          [r.rows[0].id, q.domanda, q.rispostaCorretta, q.punteggio, q.fonteQuiz || 'Nuovo Quiz']);
        count++;
      }
    }
    console.log(`Importate ${count} domande.`);
  }
  await pool.end();
})().catch((e) => { console.error(e); process.exit(1); });
