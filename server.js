const express = require('express');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const { exportQuestions } = require('./scripts/export-csv');

const app = express();
const PORT = process.env.PORT || 3000;
const WRITE_PASSWORD = process.env.WRITE_PASSWORD;

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL non impostata.');
if (!WRITE_PASSWORD) throw new Error('WRITE_PASSWORD non impostata.');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: false } : undefined
});

app.set('trust proxy', 1);
app.use(express.json({ limit: '300kb' }));

// Servo solo l'HTML, nessun altro file della cartella.
const HTML_FILE = 'LeoQuiz.html';
app.get('/', (req, res) => res.sendFile(path.join(__dirname, HTML_FILE)));
app.get('/' + HTML_FILE, (req, res) => res.sendFile(path.join(__dirname, HTML_FILE)));

function passwordOk(given) {
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(WRITE_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Troppe richieste, riprova tra qualche minuto.' }
});

// Estrae una domanda a caso per ciascun punteggio richiesto (senza ripetizioni).
async function pickQuestions(catId, points) {
  const used = [], out = [];
  for (const p of points) {
    const { rows } = await pool.query(
      `SELECT id, testo, risposta FROM domande
       WHERE categoria_id = $1 AND punteggio = $2 AND id <> ALL($3::int[])
       ORDER BY random() LIMIT 1`, [catId, p, used]);
    if (!rows.length) return null;
    used.push(rows[0].id);
    out.push({ id: rows[0].id, text: rows[0].testo, answer: rows[0].risposta, points: p });
  }
  return out;
}

// Categorie utilizzabili nei tabelloni: quelle con almeno una domanda per ogni punteggio 1-5.
app.get('/api/categorie', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT c.nome, count(d.id)::int AS totale
       FROM categorie c JOIN domande d ON d.categoria_id = c.id AND d.punteggio BETWEEN 1 AND 5
       GROUP BY c.id HAVING count(DISTINCT d.punteggio) = 5
       ORDER BY c.nome`);
    res.json({ categorie: rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore nella lettura delle categorie.' });
  }
});

// Tabellone pescato dal database: ?n=5 (da 3 a 7 categorie) e, facoltativo, categorie=A&categorie=B
// per scegliere quali categorie usare. Le restanti sono a caso. Una domanda per ogni punteggio 1-5.
app.get('/api/quiz-casuale', async (req, res) => {
  try {
    const chosen = [...new Set([].concat(req.query.categorie || []).map(String))];
    const n = req.query.n === undefined ? 5 : Number(req.query.n);
    if (!Number.isInteger(n) || n < 3 || n > 7) return res.status(400).json({ error: 'Il numero di categorie deve essere da 3 a 7.' });
    if (chosen.length > n) return res.status(400).json({ error: 'Hai scelto più categorie del numero richiesto.' });

    const eligible = (names, exclude, limit) => pool.query(
      `SELECT c.id, c.nome FROM categorie c
       JOIN domande d ON d.categoria_id = c.id AND d.punteggio BETWEEN 1 AND 5
       WHERE c.nome = ANY($1::text[]) AND c.nome <> ALL($2::text[])
       GROUP BY c.id HAVING count(DISTINCT d.punteggio) = 5
       ORDER BY random() LIMIT $3`, [names, exclude, limit]);

    let cats = [];
    if (chosen.length) {
      cats = (await eligible(chosen, [], chosen.length)).rows;
      if (cats.length !== chosen.length) return res.status(400).json({ error: 'Una delle categorie scelte non è disponibile.' });
    }
    if (cats.length < n) {
      const all = (await pool.query('SELECT nome FROM categorie')).rows.map((r) => r.nome);
      cats = cats.concat((await eligible(all, chosen, n - cats.length)).rows);
    }
    if (cats.length < n) {
      return res.status(422).json({ error: `Nel database non ci sono ${n} categorie con una domanda per ogni punteggio da 1 a 5.` });
    }
    const categories = [];
    for (const c of cats) {
      categories.push({ name: c.nome, questions: await pickQuestions(c.id, [1, 2, 3, 4, 5]) });
    }
    res.json({ categories });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore nella generazione del tabellone.' });
  }
});

// Esito di una domanda pescata dal database. Il suo punteggio (difficoltà, da 1 a 5) si adegua così:
// - sale di 1 se dall'ultimo cambio di livello ha almeno 3 errori e almeno la metà dei tentativi sbagliati;
// - scende di 1 se ha almeno 3 risposte corrette e almeno il 70% dei tentativi indovinati.
// Il livello non cambia se la categoria resterebbe senza domande a quel punteggio.
const resultLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Troppe richieste, riprova tra qualche minuto.' }
});

const NON_SVUOTA_LIVELLO = `(SELECT count(*) FROM domande x WHERE x.categoria_id = d.categoria_id AND x.punteggio = d.punteggio) > 1`;

app.post('/api/domande/:id/risultato', resultLimiter, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || typeof (req.body || {}).corretta !== 'boolean') {
    return res.status(400).json({ error: 'Richiesta non valida.' });
  }
  const ok = req.body.corretta ? 1 : 0;
  const errore = 1 - ok;
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const upd = await c.query(
      `UPDATE domande SET tentativi = tentativi + 1,
         errori = errori + $2, errori_totali = errori_totali + $2,
         corrette = corrette + $3, corrette_totali = corrette_totali + $3
       WHERE id = $1`, [id, errore, ok]);
    if (!upd.rowCount) { await c.query('ROLLBACK'); return res.status(404).json({ error: 'Domanda non trovata.' }); }
    const cambio = errore
      ? await c.query(
          `UPDATE domande d SET punteggio = punteggio + 1, tentativi = 0, errori = 0, corrette = 0
           WHERE d.id = $1 AND d.errori >= 3 AND d.errori * 2 >= d.tentativi AND d.punteggio < 5 AND ${NON_SVUOTA_LIVELLO}`, [id])
      : await c.query(
          `UPDATE domande d SET punteggio = punteggio - 1, tentativi = 0, errori = 0, corrette = 0
           WHERE d.id = $1 AND d.corrette >= 3 AND d.corrette * 10 >= d.tentativi * 7 AND d.punteggio > 1 AND ${NON_SVUOTA_LIVELLO}`, [id]);
    await c.query('COMMIT');
    res.json({ ok: true, difficoltaAumentata: errore === 1 && cambio.rowCount === 1, difficoltaDiminuita: ok === 1 && cambio.rowCount === 1 });
  } catch (err) {
    await c.query('ROLLBACK').catch(() => {});
    console.error(err);
    res.status(500).json({ error: 'Errore nel salvataggio dell\'esito.' });
  } finally {
    c.release();
  }
});

// ---------- Tabelle personalizzate ----------
const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

function validateCategories(cats) {
  if (!Array.isArray(cats) || cats.length < 3 || cats.length > 7) return null;
  const out = [];
  for (const c of cats) {
    if (!c || !Array.isArray(c.questions) || c.questions.length < 3 || c.questions.length > 6) return null;
    const name = str(c.name, 80);
    if (!name) return null;
    const questions = [];
    for (const q of c.questions) {
      const text = str(q && q.text, 1000), answer = str(q && q.answer, 1000), points = Number(q && q.points);
      if (!text || !answer || !Number.isInteger(points) || points < 1 || points > 6) return null;
      questions.push({ text, answer, points });
    }
    out.push({ name, themeId: str(c.themeId, 40), icon: str(c.icon, 60), questions });
  }
  return out;
}

const rowToBoard = (r) => ({
  id: r.id, title: r.titolo, description: r.descrizione, author: r.autore,
  isCustom: true, categories: r.categorie
});

app.get('/api/boards', async (req, res) => {
  try {
    const { rows } = await pool.query('SELECT * FROM tabelle ORDER BY creata_il DESC LIMIT 500');
    res.json({ boards: rows.map(rowToBoard) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore nella lettura delle tabelle.' });
  }
});

app.post('/api/boards', writeLimiter, async (req, res) => {
  try {
    if (!passwordOk(req.get('x-password'))) return res.status(401).json({ error: 'Password errata.' });
    const b = req.body || {};
    const titolo = str(b.title, 120);
    const categorie = validateCategories(b.categories);
    if (!titolo || !categorie) return res.status(400).json({ error: 'Tabella non valida.' });
    const id = crypto.randomBytes(5).toString('base64url');
    const { rows } = await pool.query(
      'INSERT INTO tabelle (id, titolo, descrizione, autore, categorie) VALUES ($1,$2,$3,$4,$5) RETURNING *',
      [id, titolo, str(b.description, 500), str(b.author, 80) || 'Creazione Utente', JSON.stringify(categorie)]);
    res.json({ ok: true, board: rowToBoard(rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore durante il salvataggio della tabella.' });
  }
});

app.delete('/api/boards/:id', writeLimiter, async (req, res) => {
  try {
    if (!passwordOk(req.get('x-password'))) return res.status(401).json({ error: 'Password errata.' });
    const r = await pool.query('DELETE FROM tabelle WHERE id = $1', [req.params.id]);
    if (!r.rowCount) return res.status(404).json({ error: 'Tabella non trovata.' });
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Errore durante l\'eliminazione.' });
  }
});

app.listen(PORT, async () => {
  // Allinea lo schema del database (idempotente): crea le colonne delle statistiche se mancano.
  try {
    await pool.query(fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf8'));
  } catch (err) {
    console.error('Aggiornamento schema fallito:', err.message);
  }
  console.log(`LeoQuiz attivo sulla porta ${PORT}`);
  // Scan all'avvio: salva tutte le domande del database in backup/domande.csv
  exportQuestions(pool)
    .then(({ count, file }) => console.log(`Backup CSV: ${count} domande salvate in ${file}`))
    .catch((err) => console.error('Backup CSV fallito:', err.message));
});
