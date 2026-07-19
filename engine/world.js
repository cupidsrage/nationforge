const crypto = require('crypto');
const db = require('./db');
const { TERRAIN, DEPOSITS } = require('./data');

const uid = () => crypto.randomBytes(8).toString('hex');
const now = () => Date.now();
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

const WIDTH = 16, HEIGHT = 12;

// Weighted random terrain
function rollTerrain() {
  const r = Math.random();
  if (r < 0.40) return 'plains';
  if (r < 0.58) return 'forest';
  if (r < 0.72) return 'hills';
  if (r < 0.80) return 'mountain';
  if (r < 0.92) return 'coast';
  return 'desert';
}

function rollDeposit(terrain) {
  if (Math.random() > 0.18) return 'none';
  const pool = {
    plains: ['farmland', 'goldlode'],
    coast: ['oilfield', 'farmland'],
    desert: ['oilfield', 'goldlode'],
    forest: ['oldgrowth'],
    hills: ['ironvein', 'goldlode'],
    mountain: ['ironvein', 'goldlode'],
  }[terrain] || ['none'];
  return pool[Math.floor(Math.random() * pool.length)];
}

function seedWorld() {
  const w = db.prepare('SELECT * FROM world WHERE id=1').get();
  if (w && w.seeded) return;
  db.prepare('INSERT OR REPLACE INTO world (id,width,height,turn,seeded) VALUES (1,?,?,1,1)')
    .run(WIDTH, HEIGHT);
  const ins = db.prepare('INSERT OR REPLACE INTO tiles (x,y,terrain,deposit,owner,building) VALUES (?,?,?,?,NULL,NULL)');
  const tx = db.transaction(() => {
    for (let y = 0; y < HEIGHT; y++)
      for (let x = 0; x < WIDTH; x++) {
        const t = rollTerrain();
        ins.run(x, y, t, rollDeposit(t));
      }
  });
  tx();
}

// Find an unowned tile with breathing room for a new capital.
function findCapitalSpot() {
  const taken = db.prepare('SELECT capital_x cx, capital_y cy FROM nations WHERE alive=1').all();
  const far = (x, y) => taken.every(c => Math.abs(c.cx - x) + Math.abs(c.cy - y) >= 4);
  const candidates = db.prepare("SELECT x,y FROM tiles WHERE terrain IN ('plains','coast','hills') AND owner IS NULL").all();
  for (const c of candidates.sort(() => Math.random() - 0.5)) {
    if (far(c.x, c.y)) return c;
  }
  return candidates[0] || { x: 0, y: 0 };
}

const neighbors = (x, y) => [[x+1,y],[x-1,y],[x,y+1],[x,y-1]]
  .filter(([a,b]) => a >= 0 && a < WIDTH && b >= 0 && b < HEIGHT);

module.exports = { seedWorld, findCapitalSpot, neighbors, uid, now, clamp, WIDTH, HEIGHT };
