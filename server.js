const express = require('express');
const fs = require('fs').promises;
const path = require('path');

const app = express();
const PORT = 3000;
const DB_PATH = path.join(__dirname, 'domande.json');

app.use(express.json());
app.use(express.static(__dirname));

app.post('/api/domande', async (req, res) => {
  try {
    const { categoria, punteggio, domanda, rispostaCorretta, fonteQuiz } = req.body;
    const pts = Number(punteggio);

    if (!categoria || !domanda || !rispostaCorretta || ![1, 2, 3, 4, 5].includes(pts)) {
      return res.status(400).json({ error: 'Dati non validi. Verifica categoria, punteggio (1-5), domanda e risposta.' });
    }

    const raw = await fs.readFile(DB_PATH, 'utf8');
    const db = JSON.parse(raw);

    const targetCat = (db.categorie || []).find((c) => c.nome === categoria);
    if (!targetCat) {
      return res.status(404).json({ error: 'Categoria non trovata in domande.json.' });
    }

    const nuovaDomanda = {
      domanda: String(domanda).trim(),
      rispostaCorretta: String(rispostaCorretta).trim(),
      punteggio: pts,
      fonteQuiz: String(fonteQuiz || 'Aggiunta Utente').trim()
    };

    targetCat.domande.push(nuovaDomanda);
    await fs.writeFile(DB_PATH, JSON.stringify(db, null, 2) + '\n', 'utf8');

    res.json({ ok: true, db, domanda: nuovaDomanda });
  } catch (err) {
    console.error('Errore salvataggio domande.json:', err);
    res.status(500).json({ error: 'Errore durante il salvataggio in domande.json.' });
  }
});

app.listen(PORT, () => {
  console.log(`LeoQuiz attivo su http://localhost:${PORT}/LeoQuiz_con_quiz_casuale.html`);
});
