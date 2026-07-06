/**
 * db.js — Base de données SQLite (better-sqlite3)
 * Archives Numériques RCA
 * Schéma : utilisateurs (profil, photo, téléphone), dossiers, documents (accès public/abonnés),
 * journal de revue, paiements, consultations, abonnements, paramètres du site.
 */
const path = require('path');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const db = new Database(path.join(__dirname, 'archive-rca.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  nom           TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL DEFAULT 'contributeur',  -- admin | comite | contributeur
  statut        TEXT    NOT NULL DEFAULT 'en_attente',    -- en_attente | actif | suspendu | rejete
  organisation  TEXT,
  telephone     TEXT,
  photo         TEXT,                                     -- image de profil (data URL)
  created_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS dossiers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  nom         TEXT    NOT NULL,
  description TEXT,
  categorie   TEXT,
  groupe      TEXT,                                  -- periode | presidence | ministere | pays | (libre)
  created_by  INTEGER REFERENCES users(id),
  created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS documents (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  categorie          TEXT    NOT NULL,
  type               TEXT,
  ref                TEXT,
  titre              TEXT    NOT NULL,
  org                TEXT,
  date_acte          TEXT,
  resume             TEXT,
  contenu            TEXT,
  mots_cles          TEXT,
  dossier_id         INTEGER REFERENCES dossiers(id) ON DELETE SET NULL,
  statut             TEXT    NOT NULL DEFAULT 'soumis',
  acces              TEXT    NOT NULL DEFAULT 'public',   -- public | abonnes
  auteur_id          INTEGER REFERENCES users(id),
  certifie_par       INTEGER REFERENCES users(id),
  certifie_le        TEXT,
  certification_note TEXT,
  created_at         TEXT    NOT NULL,
  updated_at         TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS reviews (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     INTEGER REFERENCES users(id),
  action      TEXT    NOT NULL,
  message     TEXT,
  created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS paiements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  reference     TEXT    NOT NULL UNIQUE,
  operateur     TEXT    NOT NULL,
  numero_masque TEXT,
  montant       INTEGER NOT NULL,
  devise        TEXT    NOT NULL DEFAULT 'XAF',
  objet         TEXT,
  type          TEXT    NOT NULL DEFAULT 'copie',    -- copie | abonnement | don
  document_id   INTEGER REFERENCES documents(id) ON DELETE SET NULL,
  user_id       INTEGER REFERENCES users(id),
  statut        TEXT    NOT NULL DEFAULT 'en_attente',
  operateur_ref TEXT,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS consultations (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS abonnements (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  paiement_ref  TEXT,
  debut         TEXT    NOT NULL,
  fin           TEXT    NOT NULL,          -- expire à la fin du mois
  created_at    TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT
);

CREATE INDEX IF NOT EXISTS idx_doc_statut  ON documents(statut);
CREATE INDEX IF NOT EXISTS idx_doc_auteur  ON documents(auteur_id);
CREATE INDEX IF NOT EXISTS idx_doc_dossier ON documents(dossier_id);
CREATE INDEX IF NOT EXISTS idx_rev_doc     ON reviews(document_id);
CREATE INDEX IF NOT EXISTS idx_pay_ref     ON paiements(reference);
CREATE INDEX IF NOT EXISTS idx_cons_user   ON consultations(user_id);
CREATE INDEX IF NOT EXISTS idx_abo_user    ON abonnements(user_id);
`);

// Migrations douces pour les bases existantes
for (const sql of [
  "ALTER TABLE users ADD COLUMN telephone TEXT",
  "ALTER TABLE users ADD COLUMN photo TEXT",
  "ALTER TABLE documents ADD COLUMN acces TEXT NOT NULL DEFAULT 'public'",
  "ALTER TABLE dossiers ADD COLUMN groupe TEXT",
  "ALTER TABLE paiements ADD COLUMN type TEXT NOT NULL DEFAULT 'copie'",
]) { try { db.exec(sql); } catch (e) { /* colonne déjà présente */ } }

const now = () => new Date().toISOString();

/* ------------------- Paramètres du site ------------------- */
const DEFAULT_SETTINGS = {
  site_nom:        'Archives Numériques',
  site_slogan:     'République Centrafricaine · Unité — Dignité — Travail',
  hero_titre:      'La mémoire officielle de la Nation',
  hero_texte:      "Recherchez, consultez et obtenez copie certifiée des actes de la République : textes réglementaires, décisions de justice, conventions et codes de conduite — vérifiés par le comité de publication.",
  annonce:         '',
  tableau_message: 'Bienvenue dans votre espace personnel des Archives Numériques.',
  don_actif:       'true',
  don_message:     "Soutenez la numérisation et la préservation des archives de la Nation.",
  abo_actif:       'true',
  abo_prix:        '5000',
  frais_pdf:       '1000',
};
function getSetting(key, def) {
  const r = db.prepare('SELECT value FROM settings WHERE key=?').get(key);
  if (r && r.value != null) return r.value;
  return def !== undefined ? def : (DEFAULT_SETTINGS[key] ?? null);
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
    .run(key, String(value ?? ''));
}
function allSettings() {
  const out = { ...DEFAULT_SETTINGS };
  for (const r of db.prepare('SELECT key,value FROM settings').all()) out[r.key] = r.value;
  return out;
}

/* ------------------- Amorçage ------------------- */
function seed() {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count > 0) { console.log('Base déjà amorcée — aucune action.'); return; }

  // Compte administrateur principal (mot de passe initial à changer dès la première connexion)
  const adminId = db.prepare(
    `INSERT INTO users (nom,email,password_hash,role,statut,organisation,created_at)
     VALUES (?,?,?,?,?,?,?)`)
    .run('Olivier MALEBADA', 'oliviermalebada@yahoo.fr',
         bcrypt.hashSync('Archives@2026', 10), 'admin', 'actif',
         'Archives Numériques RCA', now()).lastInsertRowid;

  // Paramètres par défaut
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) setSetting(k, v);

  /* --- Arborescence des dossiers d'archives --- */
  const ins = db.prepare('INSERT INTO dossiers (nom,description,categorie,groupe,created_by,created_at) VALUES (?,?,?,?,?,?)');
  const mk = (nom, description, categorie, groupe) => ins.run(nom, description, categorie, groupe, adminId, now());

  // 1) Périodes historiques (arrêtés, décrets, ordonnances… d'avant 1860 à nos jours)
  mk('Actes antérieurs à 1860', "Actes, traités et écrits antérieurs à 1860 concernant les territoires de l'actuelle République Centrafricaine.", 'textes', 'periode');
  mk('Actes 1860–1899', "Période des explorations et des premiers postes ; actes du Congo français concernant le Haut-Oubangui.", 'textes', 'periode');
  mk('Actes 1900–1929', "Colonie de l'Oubangui-Chari (créée en 1903) au sein de l'Afrique Équatoriale Française.", 'textes', 'periode');
  mk('Actes 1930–1959', "Oubangui-Chari, Territoire d'outre-mer, jusqu'à la République autonome (1958).", 'textes', 'periode');
  for (let d = 1960; d <= 2020; d += 10) {
    mk(`Actes ${d}–${d + 9}`, `Décrets, arrêtés, ordonnances et lois de la République Centrafricaine publiés entre ${d} et ${d + 9}.`, 'textes', 'periode');
  }

  // 2) Présidences
  const PRES = [
    ['Période coloniale — Oubangui-Chari (1894–1958)', "Actes des administrations coloniales du Haut-Oubangui puis de l'Oubangui-Chari."],
    ['Barthélemy Boganda — Présidence du Conseil (1958–1959)', "Actes du gouvernement de la République centrafricaine autonome."],
    ['Présidence David Dacko (1960–1965 et 1979–1981)', "Actes des deux mandats du président David Dacko."],
    ['Présidence Jean-Bédel Bokassa (1966–1979)', "Actes de la présidence puis de l'Empire centrafricain (1976–1979)."],
    ['Présidence André Kolingba (1981–1993)', "Actes du Comité militaire de redressement national puis de la présidence Kolingba."],
    ['Présidence Ange-Félix Patassé (1993–2003)', "Actes de la présidence Patassé."],
    ['Présidence François Bozizé (2003–2013)', "Actes de la présidence Bozizé."],
    ['Transition Michel Djotodia (2013–2014)', "Actes de la période de transition."],
    ['Transition Catherine Samba-Panza (2014–2016)', "Actes de la transition conduite par Catherine Samba-Panza."],
    ['Présidence Faustin-Archange Touadéra (depuis 2016)', "Actes de la présidence Touadéra."],
  ];
  for (const [n, d] of PRES) mk(n, d, 'textes', 'presidence');

  // 3) Ministères et institutions
  const MIN = ['Présidence de la République', 'Primature', 'Ministère de la Justice',
    'Ministère des Finances et du Budget', "Ministère de l'Agriculture et du Développement Rural",
    "Ministère de l'Administration du Territoire", 'Ministère de la Fonction Publique',
    "Ministère de l'Éducation Nationale", 'Ministère de la Santé et de la Population',
    'Ministère de la Défense Nationale', 'Ministère du Commerce et de l’Industrie',
    'Ministère des Mines et de la Géologie', 'Ministère des Eaux, Forêts, Chasse et Pêche',
    'Ministère des Affaires Étrangères'];
  for (const n of MIN) mk(n, `Arrêtés, décisions et circulaires — ${n}.`, 'textes', 'ministere');

  // 4) Conventions par pays / partenaires
  const PAYS = ['France', 'Cameroun', 'Tchad', 'Congo', 'République Démocratique du Congo',
    'Soudan', 'Soudan du Sud', 'Chine', 'Russie', 'États-Unis',
    'Union Européenne', 'Nations Unies', 'CEMAC', 'Union Africaine', 'Banque Mondiale / FMI'];
  for (const p of PAYS) mk(`Conventions — ${p}`, `Conventions, accords et protocoles conclus avec ${p}.`, 'conventions', 'pays');

  console.log('✔ Amorçage terminé — Archives Numériques RCA.');
  console.log('  Administrateur : oliviermalebada@yahoo.fr / Archives@2026');
  console.log('  ⚠ Changez ce mot de passe dès la première connexion (Tableau de bord → Profil).');
  console.log(`  ${db.prepare('SELECT COUNT(*) c FROM dossiers').get().c} dossiers d'archives créés (périodes, présidences, ministères, pays).`);
}

module.exports = { db, seed, now, getSetting, setSetting, allSettings };

if (require.main === module && process.argv.includes('--seed')) seed();
