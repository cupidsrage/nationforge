const express = require('express');
const crypto = require('crypto');
const path = require('path');
const db = require('./engine/db');
const data = require('./engine/data');
const { seedWorld, findCapitalSpot, neighbors, uid, now, clamp, WIDTH, HEIGHT } = require('./engine/world');
const { tryAdvanceTurn, modifiers, hasTech, logEvent, tileOutput } = require('./engine/turn');
const { resolveBattle, getStatus, runSpyOp, SPY_OPS } = require('./engine/combat');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

seedWorld();

// ---------- auth ----------
function auth(req, res, next) {
  const id = req.header('x-nation-id'), token = req.header('x-nation-token');
  const n = db.prepare('SELECT * FROM nations WHERE id=?').get(id);
  if (!n || n.token !== token) return res.status(401).json({ error: 'bad credentials' });
  if (!n.alive) return res.status(403).json({ error: 'your nation has been eliminated' });
  req.nation = n;
  next();
}
const reload = id => db.prepare('SELECT * FROM nations WHERE id=?').get(id);
const worldTurn = () => db.prepare('SELECT turn FROM world WHERE id=1').get().turn;

function relKey(a, b) { return a < b ? [a, b] : [b, a]; }
function getRelation(a, b) {
  const [x, y] = relKey(a, b);
  let r = db.prepare('SELECT * FROM relations WHERE a=? AND b=?').get(x, y);
  if (!r) { db.prepare('INSERT INTO relations (a,b) VALUES (?,?)').run(x, y); r = { a: x, b: y, status: 'neutral', standing: 0 }; }
  return r;
}
function setRelation(a, b, fields) {
  const [x, y] = relKey(a, b); getRelation(x, y);
  const sets = Object.keys(fields).map(k => `${k}=?`).join(', ');
  db.prepare(`UPDATE relations SET ${sets} WHERE a=? AND b=?`).run(...Object.values(fields), x, y);
}

// ---------- static data ----------
app.get('/api/data', (req, res) => res.json({
  terrain: data.TERRAIN, deposits: data.DEPOSITS, buildings: data.BUILDINGS,
  units: data.UNITS, tech: data.TECH, laws: data.LAWS, ideologies: data.IDEOLOGIES,
  factions: data.FACTIONS, resources: data.RESOURCES, spyOps: SPY_OPS,
}));

// ---------- found a nation ----------
const COLORS = ['#e0a338','#4a8fb0','#c0563e','#6a9a5b','#9264b0','#3fae9b','#b5793a','#c14d78'];
app.post('/api/nations', (req, res) => {
  const { name, leader, ideology } = req.body;
  if (!name || !leader) return res.status(400).json({ error: 'name and leader required' });
  if (!data.IDEOLOGIES[ideology]) return res.status(400).json({ error: 'pick a valid ideology' });
  const id = uid(), token = crypto.randomBytes(16).toString('hex');
  const spot = findCapitalSpot();
  const count = db.prepare('SELECT COUNT(*) c FROM nations').get().c;
  const color = COLORS[count % COLORS.length];

  db.prepare(`INSERT INTO nations (id,token,name,leader,ideology,color,capital_x,capital_y,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(id, token, name, leader, ideology, color, spot.x, spot.y, now());

  // claim capital + neighbors, place a market on capital
  db.prepare('UPDATE tiles SET owner=?, building=? WHERE x=? AND y=?').run(id, 'market', spot.x, spot.y);
  for (const [nx, ny] of neighbors(spot.x, spot.y)) {
    const t = db.prepare('SELECT owner FROM tiles WHERE x=? AND y=?').get(nx, ny);
    if (t && !t.owner) db.prepare('UPDATE tiles SET owner=? WHERE x=? AND y=?').run(id, nx, ny);
  }
  db.prepare('INSERT INTO research_queue (nation_id,tech,progress) VALUES (?,NULL,0)').run(id);

  // starting army at capital
  const aid = uid();
  db.prepare('INSERT INTO armies (id,nation_id,x,y) VALUES (?,?,?,?)').run(aid, id, spot.x, spot.y);
  db.prepare('INSERT INTO army_units (army_id,unit,count,hp) VALUES (?,?,?,?)').run(aid, 'militia', 3, data.UNITS.militia.hp);

  logEvent(id, worldTurn(), 'founding', `${name} founded under ${leader}. Capital at (${spot.x},${spot.y}).`);
  res.json({ id, token, name, leader, capital: spot });
});

// ---------- nation dashboard ----------
app.get('/api/nation', auth, (req, res) => {
  const n = req.nation;
  const techs = db.prepare('SELECT tech FROM techs WHERE nation_id=?').all(n.id).map(r => r.tech);
  const rq = db.prepare('SELECT * FROM research_queue WHERE nation_id=?').get(n.id);
  const tiles = db.prepare('SELECT COUNT(*) c FROM tiles WHERE owner=?').get(n.id).c;
  const armies = db.prepare('SELECT COUNT(*) c FROM armies WHERE nation_id=?').get(n.id).c;
  const m = modifiers(n);
  res.json({ ...n, techs, researchQueue: rq, tileCount: tiles, armyCount: armies, modifiers: m, worldTurn: worldTurn() });
});

// ---------- the map ----------
app.get('/api/map', auth, (req, res) => {
  const tiles = db.prepare('SELECT * FROM tiles').all();
  const nations = db.prepare('SELECT id,name,color FROM nations').all();
  const colorMap = Object.fromEntries(nations.map(n => [n.id, n.color]));
  const nameMap = Object.fromEntries(nations.map(n => [n.id, n.name]));
  const armies = db.prepare('SELECT a.id,a.nation_id,a.x,a.y,a.moved FROM armies a').all();
  const armyByTile = {};
  for (const a of armies) {
    const units = db.prepare('SELECT unit,count FROM army_units WHERE army_id=?').all(a.id);
    const total = units.reduce((s, u) => s + u.count, 0);
    (armyByTile[`${a.x},${a.y}`] ||= []).push({ id: a.id, nation: a.nation_id, mine: a.nation_id === req.nation.id, total, moved: a.moved });
  }
  res.json({
    width: WIDTH, height: HEIGHT, me: req.nation.id,
    tiles: tiles.map(t => ({
      x: t.x, y: t.y, terrain: t.terrain, deposit: t.deposit,
      owner: t.owner, ownerColor: t.owner ? colorMap[t.owner] : null,
      ownerName: t.owner ? nameMap[t.owner] : null,
      building: t.building, mine: t.owner === req.nation.id,
      armies: armyByTile[`${t.x},${t.y}`] || [],
    })),
  });
});

// ---------- build a building ----------
app.post('/api/build', auth, (req, res) => {
  const n = req.nation; const { x, y, building } = req.body;
  const b = data.BUILDINGS[building];
  if (!b) return res.status(400).json({ error: 'unknown building' });
  const tile = db.prepare('SELECT * FROM tiles WHERE x=? AND y=?').get(x, y);
  if (!tile || tile.owner !== n.id) return res.status(400).json({ error: 'you must own this tile' });
  if (tile.building) return res.status(400).json({ error: 'tile already has a building' });
  if (b.req && !b.req(tile.terrain)) return res.status(400).json({ error: `${b.name} can't be built on ${tile.terrain}` });
  if (b.needsTech && !hasTech(n.id, b.needsTech)) return res.status(400).json({ error: `requires ${data.TECH[b.needsTech].name}` });
  for (const [k, v] of Object.entries(b.cost)) if (n[k] < v) return res.status(400).json({ error: `need ${v} ${k}` });
  for (const [k, v] of Object.entries(b.cost)) db.prepare(`UPDATE nations SET ${k}=${k}-? WHERE id=?`).run(v, n.id);
  db.prepare('UPDATE tiles SET building=? WHERE x=? AND y=?').run(building, x, y);
  logEvent(n.id, worldTurn(), 'build', `Built ${b.name} at (${x},${y}).`);
  res.json(reload(n.id));
});

// ---------- claim an adjacent unowned tile ----------
app.post('/api/claim', auth, (req, res) => {
  const n = req.nation; const { x, y } = req.body;
  const tile = db.prepare('SELECT * FROM tiles WHERE x=? AND y=?').get(x, y);
  if (!tile) return res.status(400).json({ error: 'no such tile' });
  if (tile.owner) return res.status(400).json({ error: 'tile already owned' });
  const adjMine = neighbors(x, y).some(([nx, ny]) => {
    const t = db.prepare('SELECT owner FROM tiles WHERE x=? AND y=?').get(nx, ny);
    return t && t.owner === n.id;
  });
  if (!adjMine) return res.status(400).json({ error: 'must be adjacent to your territory' });
  const cost = 40;
  if (n.gold < cost) return res.status(400).json({ error: `claiming costs ${cost} gold` });
  db.prepare('UPDATE nations SET gold=gold-? WHERE id=?').run(cost, n.id);
  db.prepare('UPDATE tiles SET owner=? WHERE x=? AND y=?').run(n.id, x, y);
  logEvent(n.id, worldTurn(), 'expand', `Claimed tile (${x},${y}).`);
  res.json(reload(n.id));
});

// ---------- research ----------
app.post('/api/research', auth, (req, res) => {
  const n = req.nation; const { tech } = req.body;
  const def = data.TECH[tech];
  if (!def) return res.status(400).json({ error: 'unknown tech' });
  if (hasTech(n.id, tech)) return res.status(400).json({ error: 'already researched' });
  const owned = db.prepare('SELECT tech FROM techs WHERE nation_id=?').all(n.id).map(r => r.tech);
  if (!def.prereq.every(p => owned.includes(p))) return res.status(400).json({ error: 'missing prerequisites' });
  db.prepare('UPDATE research_queue SET tech=?, progress=? WHERE nation_id=?').run(tech, n.research, n.id);
  db.prepare('UPDATE nations SET research=0 WHERE id=?').run(n.id); // pour banked research in
  res.json({ ok: true, researching: def.name });
});

// ---------- laws & taxes ----------
app.post('/api/laws', auth, (req, res) => {
  const n = req.nation; const { category, option, tax_rate } = req.body;
  if (tax_rate != null) db.prepare('UPDATE nations SET tax_rate=? WHERE id=?').run(clamp(+tax_rate, 0, 90), n.id);
  if (category && option) {
    const law = data.LAWS[category];
    if (!law || !law.options[option]) return res.status(400).json({ error: 'invalid law' });
    db.prepare(`UPDATE nations SET law_${category}=? WHERE id=?`).run(option, n.id);
    // shift faction support per the option's effect
    const eff = law.options[option].effect;
    for (const fac of ['labor', 'business', 'military', 'populace'])
      if (eff[fac]) db.prepare(`UPDATE nations SET fac_${fac}=MAX(0,MIN(100,fac_${fac}+?)) WHERE id=?`).run(eff[fac], n.id);
    logEvent(n.id, worldTurn(), 'politics', `Enacted ${law.options[option].name}.`);
  }
  res.json(reload(n.id));
});

// ---------- recruit units (needs barracks on the tile) ----------
app.post('/api/recruit', auth, (req, res) => {
  const n = req.nation; const { x, y, unit, count } = req.body;
  const u = data.UNITS[unit]; const qty = clamp(parseInt(count) || 0, 1, 50);
  if (!u) return res.status(400).json({ error: 'unknown unit' });
  if (u.needsTech && !hasTech(n.id, u.needsTech)) return res.status(400).json({ error: `requires ${data.TECH[u.needsTech].name}` });
  const tile = db.prepare('SELECT * FROM tiles WHERE x=? AND y=?').get(x, y);
  if (!tile || tile.owner !== n.id || tile.building !== 'barracks')
    return res.status(400).json({ error: 'recruit at a tile with your Barracks' });
  const m = modifiers(n);
  const cost = {}; for (const [k, v] of Object.entries(u.cost)) cost[k] = Math.ceil(v * (m.unitCost || 1) * qty);
  for (const [k, v] of Object.entries(cost)) if (n[k] < v) return res.status(400).json({ error: `need ${v} ${k}` });
  for (const [k, v] of Object.entries(cost)) db.prepare(`UPDATE nations SET ${k}=${k}-? WHERE id=?`).run(v, n.id);

  let army = db.prepare('SELECT * FROM armies WHERE nation_id=? AND x=? AND y=?').get(n.id, x, y);
  if (!army) { const aid = uid(); db.prepare('INSERT INTO armies (id,nation_id,x,y) VALUES (?,?,?,?)').run(aid, n.id, x, y); army = { id: aid }; }
  const existing = db.prepare('SELECT count FROM army_units WHERE army_id=? AND unit=?').get(army.id, unit);
  if (existing) db.prepare('UPDATE army_units SET count=count+? WHERE army_id=? AND unit=?').run(qty, army.id, unit);
  else db.prepare('INSERT INTO army_units (army_id,unit,count,hp) VALUES (?,?,?,?)').run(army.id, unit, qty, u.hp);
  logEvent(n.id, worldTurn(), 'recruit', `Recruited ${qty} ${u.name} at (${x},${y}).`);
  res.json(reload(n.id));
});

// ---------- army detail ----------
app.get('/api/armies', auth, (req, res) => {
  const armies = db.prepare('SELECT * FROM armies WHERE nation_id=?').all(req.nation.id);
  res.json(armies.map(a => ({
    ...a, units: db.prepare('SELECT unit,count,hp FROM army_units WHERE army_id=?').all(a.id),
    moveLeft: Math.max(0, 3 - a.moved),
  })));
});

// ---------- move / attack ----------
app.post('/api/move', auth, (req, res) => {
  const n = req.nation; const { armyId, x, y } = req.body;
  const army = db.prepare('SELECT * FROM armies WHERE id=? AND nation_id=?').get(armyId, n.id);
  if (!army) return res.status(400).json({ error: 'no such army' });
  if (Math.abs(army.x - x) + Math.abs(army.y - y) !== 1) return res.status(400).json({ error: 'move one tile at a time (orthogonally)' });
  const tile = db.prepare('SELECT * FROM tiles WHERE x=? AND y=?').get(x, y);
  if (!tile) return res.status(400).json({ error: 'off map' });
  const moveCost = data.TERRAIN[tile.terrain].move;
  if (army.moved + moveCost > 3) return res.status(400).json({ error: 'not enough movement left this turn' });
  db.prepare('UPDATE armies SET moved=moved+? WHERE id=?').run(moveCost, armyId);

  const result = resolveBattle(armyId, x, y, worldTurn());
  res.json(result);
});

// ---------- world overview ----------
app.get('/api/world', auth, (req, res) => {
  const me = req.nation.id;
  const nations = db.prepare('SELECT id,name,leader,ideology,color,alive FROM nations WHERE alive=1').all();
  res.json(nations.map(x => {
    const tiles = db.prepare('SELECT COUNT(*) c FROM tiles WHERE owner=?').get(x.id).c;
    const armies = db.prepare('SELECT COUNT(*) c FROM armies WHERE nation_id=?').get(x.id).c;
    const rel = x.id === me ? null : getRelation(me, x.id);
    return { ...x, tiles, armies, isMe: x.id === me, relation: rel ? rel.status : 'self', standing: rel ? rel.standing : null };
  }));
});

// ---------- diplomacy ----------
app.post('/api/diplomacy', auth, (req, res) => {
  const me = req.nation; const { target, action } = req.body;
  const other = db.prepare('SELECT * FROM nations WHERE id=? AND alive=1').get(target);
  if (!other || target === me.id) return res.status(400).json({ error: 'invalid target' });
  const rel = getRelation(me.id, target);
  const acts = {
    ally: () => setRelation(me.id, target, { status: 'allied', standing: clamp(rel.standing + 30, -100, 100) }),
    break: () => setRelation(me.id, target, { status: 'neutral', standing: clamp(rel.standing - 20, -100, 100) }),
    declare_war: () => setRelation(me.id, target, { status: 'war', standing: clamp(rel.standing - 50, -100, 100) }),
    make_peace: () => setRelation(me.id, target, { status: 'neutral', standing: clamp(rel.standing + 15, -100, 100) }),
  };
  if (!acts[action]) return res.status(400).json({ error: 'unknown action' });
  acts[action]();
  logEvent(me.id, worldTurn(), 'diplomacy', `${action.replace('_', ' ')} with ${other.name}.`);
  logEvent(target, worldTurn(), 'diplomacy', `${me.name} chose to ${action.replace('_', ' ')} with you.`);
  res.json(getRelation(me.id, target));
});

// ---------- trade treaty ----------
app.post('/api/treaty', auth, (req, res) => {
  const me = req.nation; const { target, give, get, kind } = req.body;
  const other = db.prepare('SELECT * FROM nations WHERE id=? AND alive=1').get(target);
  if (!other || target === me.id) return res.status(400).json({ error: 'invalid target' });
  const id = db.prepare(`INSERT INTO treaties (a,b,kind,give_json,get_json,status,created_turn)
    VALUES (?,?,?,?,?,'proposed',?)`)
    .run(me.id, target, kind || 'trade', JSON.stringify(give || {}), JSON.stringify(get || {}), worldTurn()).lastInsertRowid;
  logEvent(target, worldTurn(), 'diplomacy', `${me.name} proposed a ${kind || 'trade'} treaty.`);
  res.json({ id, status: 'proposed' });
});
app.get('/api/treaties', auth, (req, res) => {
  const me = req.nation.id;
  const rows = db.prepare('SELECT * FROM treaties WHERE a=? OR b=?').all(me, me);
  res.json(rows.map(r => ({ ...r, give: JSON.parse(r.give_json), get: JSON.parse(r.get_json), incoming: r.b === me && r.status === 'proposed' })));
});
app.post('/api/treaty/respond', auth, (req, res) => {
  const me = req.nation; const { id, accept } = req.body;
  const t = db.prepare('SELECT * FROM treaties WHERE id=? AND b=?').get(id, me.id);
  if (!t || t.status !== 'proposed') return res.status(400).json({ error: 'no pending treaty' });
  db.prepare('UPDATE treaties SET status=? WHERE id=?').run(accept ? 'active' : 'rejected', id);
  if (accept && t.kind === 'alliance') setRelation(t.a, t.b, { status: 'allied' });
  logEvent(t.a, worldTurn(), 'diplomacy', `${me.name} ${accept ? 'accepted' : 'rejected'} your treaty.`);
  res.json({ ok: true });
});

// ---------- espionage ----------
app.post('/api/spy/train', auth, (req, res) => {
  const n = req.nation;
  if (!hasTech(n.id, 'espionage')) return res.status(400).json({ error: 'research Espionage first' });
  if (n.gold < 150) return res.status(400).json({ error: 'need 150 gold' });
  db.prepare('UPDATE nations SET gold=gold-150 WHERE id=?').run(n.id);
  const sid = uid();
  db.prepare("INSERT INTO spies (id,owner,location,cover,status) VALUES (?,?,'home',100,'idle')").run(sid, n.id);
  logEvent(n.id, worldTurn(), 'spy', 'Trained a new intelligence agent.');
  res.json({ id: sid });
});
app.get('/api/spies', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM spies WHERE owner=?').all(req.nation.id));
});
app.post('/api/spy/deploy', auth, (req, res) => {
  const n = req.nation; const { spyId, target } = req.body;
  const spy = db.prepare('SELECT * FROM spies WHERE id=? AND owner=?').get(spyId, n.id);
  if (!spy) return res.status(400).json({ error: 'no such spy' });
  const other = db.prepare('SELECT id FROM nations WHERE id=? AND alive=1').get(target);
  if (!other && target !== 'home') return res.status(400).json({ error: 'invalid target' });
  db.prepare('UPDATE spies SET location=? WHERE id=?').run(target, spyId);
  res.json({ ok: true });
});
app.post('/api/spy/op', auth, (req, res) => {
  const { spyId, op } = req.body;
  const result = runSpyOp(req.nation, spyId, op, worldTurn());
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

// ---------- end turn ----------
app.post('/api/endturn', auth, (req, res) => {
  db.prepare('UPDATE nations SET turn_ready=1 WHERE id=?').run(req.nation.id);
  const result = tryAdvanceTurn();
  res.json({ ...result, worldTurn: worldTurn() });
});

// ---------- events & leaderboard ----------
app.get('/api/events', auth, (req, res) => {
  res.json(db.prepare('SELECT * FROM events WHERE nation_id=? ORDER BY id DESC LIMIT 50').all(req.nation.id));
});
app.get('/api/leaderboard', (req, res) => {
  const nations = db.prepare('SELECT * FROM nations WHERE alive=1').all();
  const scored = nations.map(n => {
    const tiles = db.prepare('SELECT COUNT(*) c FROM tiles WHERE owner=?').get(n.id).c;
    const techs = db.prepare('SELECT COUNT(*) c FROM techs WHERE nation_id=?').get(n.id).c;
    const mil = db.prepare('SELECT COALESCE(SUM(count),0) c FROM army_units au JOIN armies a ON a.id=au.army_id WHERE a.nation_id=?').get(n.id).c;
    return { name: n.name, leader: n.leader, ideology: n.ideology, color: n.color,
      tiles, techs, military: mil,
      score: Math.round(tiles * 100 + techs * 60 + mil * 8 + n.gold * 0.1 - n.unrest) };
  }).sort((a, b) => b.score - a.score);
  res.json(scored);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Nation Forge running on ${PORT}`));
