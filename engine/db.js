const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(process.env.DB_PATH || path.join(__dirname, '..', 'nationforge.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS world (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  width INTEGER, height INTEGER, turn INTEGER DEFAULT 1, seeded INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS nations (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL,
  name TEXT NOT NULL,
  leader TEXT NOT NULL,
  ideology TEXT NOT NULL,
  color TEXT,
  -- resource stockpiles
  food REAL DEFAULT 200, timber REAL DEFAULT 150, ore REAL DEFAULT 100,
  oil REAL DEFAULT 40, goods REAL DEFAULT 60, gold REAL DEFAULT 500, research REAL DEFAULT 0,
  -- politics
  happiness REAL DEFAULT 55,
  unrest REAL DEFAULT 0,
  tax_rate REAL DEFAULT 20,
  fac_labor REAL DEFAULT 50, fac_business REAL DEFAULT 50,
  fac_military REAL DEFAULT 50, fac_populace REAL DEFAULT 50,
  -- active laws
  law_economy TEXT DEFAULT 'mixed',
  law_conscription TEXT DEFAULT 'volunteer',
  law_civil TEXT DEFAULT 'balanced',
  -- meta
  capital_x INTEGER, capital_y INTEGER,
  turn_ready INTEGER DEFAULT 0,     -- has this nation ended its turn?
  alive INTEGER DEFAULT 1,
  created_at INTEGER
);

CREATE TABLE IF NOT EXISTS tiles (
  x INTEGER, y INTEGER,
  terrain TEXT, deposit TEXT DEFAULT 'none',
  owner TEXT,                        -- nation id or NULL
  building TEXT,                     -- building key or NULL
  building_hp REAL DEFAULT 100,
  PRIMARY KEY (x, y)
);

CREATE TABLE IF NOT EXISTS techs (
  nation_id TEXT, tech TEXT,
  PRIMARY KEY (nation_id, tech)
);

CREATE TABLE IF NOT EXISTS research_queue (
  nation_id TEXT PRIMARY KEY,
  tech TEXT, progress REAL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS armies (
  id TEXT PRIMARY KEY,
  nation_id TEXT,
  x INTEGER, y INTEGER,
  moved INTEGER DEFAULT 0            -- movement used this turn
);

CREATE TABLE IF NOT EXISTS army_units (
  army_id TEXT, unit TEXT, count INTEGER, hp REAL,
  PRIMARY KEY (army_id, unit)
);

CREATE TABLE IF NOT EXISTS relations (
  a TEXT, b TEXT,
  status TEXT DEFAULT 'neutral',     -- neutral, allied, war, trade
  standing REAL DEFAULT 0,
  PRIMARY KEY (a, b)
);

CREATE TABLE IF NOT EXISTS treaties (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  a TEXT, b TEXT, kind TEXT,         -- alliance, trade, nonaggression
  give_json TEXT, get_json TEXT,     -- per-turn resource flows
  status TEXT DEFAULT 'proposed',    -- proposed, active, rejected, ended
  created_turn INTEGER
);

CREATE TABLE IF NOT EXISTS spies (
  id TEXT PRIMARY KEY,
  owner TEXT, location TEXT,          -- nation id where spy is placed (or 'home')
  cover REAL DEFAULT 100,             -- 0..100, drops on ops, blown at 0
  status TEXT DEFAULT 'idle'
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nation_id TEXT, turn INTEGER, kind TEXT, message TEXT, ts INTEGER
);
`);

module.exports = db;
