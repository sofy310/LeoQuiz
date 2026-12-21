CREATE TABLE IF NOT EXISTS categorie (
  id SERIAL PRIMARY KEY,
  nome TEXT NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS domande (
  id SERIAL PRIMARY KEY,
  categoria_id INTEGER NOT NULL REFERENCES categorie(id) ON DELETE CASCADE,
  testo TEXT NOT NULL,
  risposta TEXT NOT NULL,
  punteggio SMALLINT NOT NULL CHECK (punteggio BETWEEN 1 AND 5)
);
ALTER TABLE domande DROP COLUMN IF EXISTS fonte, DROP COLUMN IF EXISTS creata_il;
-- Statistiche di gioco: con 'errori' (finestra corrente) e 'tentativi' il server alza la difficoltà
-- delle domande sbagliate spesso; 'errori_totali' conserva lo storico degli errori.
ALTER TABLE domande ADD COLUMN IF NOT EXISTS tentativi INTEGER NOT NULL DEFAULT 0,
                    ADD COLUMN IF NOT EXISTS errori INTEGER NOT NULL DEFAULT 0,
                    ADD COLUMN IF NOT EXISTS errori_totali INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_domande_categoria ON domande (categoria_id, punteggio);

CREATE TABLE IF NOT EXISTS tabelle (
  id TEXT PRIMARY KEY,
  titolo TEXT NOT NULL,
  descrizione TEXT NOT NULL DEFAULT '',
  autore TEXT NOT NULL DEFAULT '',
  categorie JSONB NOT NULL,
  creata_il TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_tabelle_creata ON tabelle (creata_il DESC);
