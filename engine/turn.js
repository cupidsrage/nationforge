const db = require('./db');
const { RESOURCES, TERRAIN, DEPOSITS, BUILDINGS, UNITS, TECH, LAWS, IDEOLOGIES } = require('./data');
const { clamp, now } = require('./world');

function logEvent(nationId, turn, kind, message) {
  db.prepare('INSERT INTO events (nation_id,turn,kind,message,ts) VALUES (?,?,?,?,?)')
    .run(nationId, turn, kind, message, now());
}

function hasTech(nid, tech) {
  return !!db.prepare('SELECT 1 FROM techs WHERE nation_id=? AND tech=?').get(nid, tech);
}

// Collect a nation's aggregate law/ideology modifiers.
function modifiers(n) {
  const m = { goldMult: 1, prodMult: 1, research: 1, unitCost: 1, unrest: 0, supply: 0, tradeBonus: 0, spyDef: 0, artyAtk: 0, farmYield: 0 };
  const ideo = IDEOLOGIES[n.ideology];
  if (ideo) for (const [k, v] of Object.entries(ideo.bonus)) m[k] = (k.endsWith('Mult') || k === 'research' || k === 'unitCost') ? (m[k] || 1) * v : (m[k] || 0) + v;
  for (const cat of ['economy', 'conscription', 'civil']) {
    const law = LAWS[cat]; const opt = law.options[n['law_' + cat]];
    if (!opt) continue;
    for (const [k, v] of Object.entries(opt.effect)) {
      if (['goldMult','prodMult','research','unitCost'].includes(k)) m[k] = (m[k] || 1) * v;
      else if (['labor','business','military','populace'].includes(k)) { /* faction shifts handled on law change */ }
      else m[k] = (m[k] || 0) + v;
    }
  }
  // tech bonuses
  for (const [key, t] of Object.entries(TECH)) {
    if (t.bonus && hasTech(n.id, key)) for (const [k, v] of Object.entries(t.bonus)) m[k] = (m[k] || 0) + v;
  }
  return m;
}

// Compute a single tile's production for its owner.
function tileOutput(tile, m) {
  const out = {};
  const add = (obj, mult = 1) => { for (const [k, v] of Object.entries(obj || {})) out[k] = (out[k] || 0) + v * mult; };
  const terr = TERRAIN[tile.terrain];
  const dep = DEPOSITS[tile.deposit] || DEPOSITS.none;
  if (tile.building) {
    const b = BUILDINGS[tile.building];
    if (b) {
      let prod = { ...b.produces };
      // farm gets terrain + deposit food folded in, plus agriculture tech
      if (tile.building === 'farm') {
        prod.food = (prod.food || 0) * (1 + (m.farmYield || 0));
      }
      add(prod, m.prodMult);
      // deposit amplifies matching building output
      add(dep.bonus, 0.5);
    }
  } else {
    // undeveloped owned tile yields a fraction of base terrain
    add(terr.yields, 0.3);
  }
  return out;
}

// Process one nation's economy for the turn. Returns summary.
function processNation(n, turn) {
  const m = modifiers(n);
  const tiles = db.prepare('SELECT * FROM tiles WHERE owner=?').all(n.id);
  const gain = {}; const cost = {};
  const addTo = (bag, obj, mult = 1) => { for (const [k, v] of Object.entries(obj || {})) bag[k] = (bag[k] || 0) + v * mult; };

  // Production
  for (const tile of tiles) addTo(gain, tileOutput(tile, m));

  // Building upkeep
  for (const tile of tiles) if (tile.building) addTo(cost, BUILDINGS[tile.building].upkeep);

  // Army upkeep
  const armies = db.prepare('SELECT id FROM armies WHERE nation_id=?').all(n.id);
  let soldiers = 0;
  for (const a of armies) {
    const units = db.prepare('SELECT unit,count FROM army_units WHERE army_id=?').all(a.id);
    for (const u of units) { addTo(cost, UNITS[u.unit].upkeep, u.count); soldiers += u.count; }
  }

  // Population/food: happiness drives implicit population; food shortfall hurts
  addTo(cost, { food: Math.max(1, Math.round(soldiers * 0.2)) }); // civilian food baseline via soldiers proxy

  // Gold from tax (scaled by economy) + market buildings already in gain
  const taxGold = (gain.goods || 0) * 0.5 * (n.tax_rate / 100) * m.goldMult;
  gain.gold = (gain.gold || 0) * m.goldMult + taxGold;

  // Apply net to stockpiles
  const updates = {};
  for (const r of RESOURCES) {
    const net = (gain[r] || 0) - (cost[r] || 0);
    updates[r] = n[r] + net;
  }

  // Shortages: negative stockpile clamps to 0 and stokes unrest
  let unrestDelta = m.unrest || 0;
  let shortage = false;
  for (const r of RESOURCES) {
    if (updates[r] < 0) {
      if (r === 'food' || r === 'gold') { unrestDelta += 8; shortage = true; }
      else unrestDelta += 3;
      updates[r] = 0;
    }
  }

  // Happiness from tax burden and surplus
  let happiness = n.happiness;
  happiness -= (n.tax_rate - 20) * 0.15;
  happiness += shortage ? -6 : 1.2;
  happiness = clamp(happiness, 0, 100);

  // Faction approval average influences unrest
  const approval = (n.fac_labor + n.fac_business + n.fac_military + n.fac_populace) / 4;
  unrestDelta += approval < 40 ? 5 : approval > 65 ? -4 : -1;
  let unrest = clamp(n.unrest + unrestDelta, 0, 100);

  // Research progress
  const rq = db.prepare('SELECT * FROM research_queue WHERE nation_id=?').get(n.id);
  let researchNote = null;
  const researchGain = (gain.research || 0) * (m.research || 1);
  updates.research = (updates.research || 0); // research stockpile as flow
  if (rq && rq.tech) {
    const def = TECH[rq.tech];
    let prog = rq.progress + researchGain + (updates.research);
    updates.research = 0; // consumed into current project
    if (prog >= def.cost) {
      db.prepare('INSERT OR IGNORE INTO techs (nation_id,tech) VALUES (?,?)').run(n.id, rq.tech);
      db.prepare('UPDATE research_queue SET tech=NULL, progress=0 WHERE nation_id=?').run(n.id);
      researchNote = `Researched ${def.name}.`;
      logEvent(n.id, turn, 'research', researchNote);
    } else {
      db.prepare('UPDATE research_queue SET progress=? WHERE nation_id=?').run(prog, n.id);
    }
  } else {
    updates.research = n.research + researchGain; // bank it
  }

  // Rebellion: very high unrest can flip a random tile to unowned
  if (unrest >= 85) {
    const owned = db.prepare("SELECT x,y FROM tiles WHERE owner=? AND (x!=? OR y!=?)").all(n.id, n.capital_x, n.capital_y);
    if (owned.length) {
      const t = owned[Math.floor(Math.random() * owned.length)];
      db.prepare('UPDATE tiles SET owner=NULL, building=NULL WHERE x=? AND y=?').run(t.x, t.y);
      logEvent(n.id, turn, 'rebellion', `Rebels seized a province at (${t.x},${t.y})! Unrest is critical.`);
      unrest = clamp(unrest - 15, 0, 100);
    }
  }

  // Persist
  db.prepare(`UPDATE nations SET food=?,timber=?,ore=?,oil=?,goods=?,gold=?,research=?,
    happiness=?,unrest=? WHERE id=?`)
    .run(updates.food, updates.timber, updates.ore, updates.oil, updates.goods,
         updates.gold, updates.research, happiness, unrest, n.id);

  return { gain, cost, happiness, unrest, researchNote, soldiers };
}

// Reset per-turn army movement and process treaties (resource flows).
function processTreaties(turn) {
  const active = db.prepare("SELECT * FROM treaties WHERE status='active'").all();
  for (const t of active) {
    const give = JSON.parse(t.give_json || '{}');
    const get = JSON.parse(t.get_json || '{}');
    // a gives 'give' to b, receives 'get'
    const a = db.prepare('SELECT * FROM nations WHERE id=?').get(t.a);
    const b = db.prepare('SELECT * FROM nations WHERE id=?').get(t.b);
    if (!a || !b) continue;
    const canPay = (nat, bag) => Object.entries(bag).every(([k, v]) => nat[k] >= v);
    if (canPay(a, give) && canPay(b, get)) {
      for (const [k, v] of Object.entries(give)) {
        db.prepare(`UPDATE nations SET ${k}=${k}-? WHERE id=?`).run(v, a.id);
        db.prepare(`UPDATE nations SET ${k}=${k}+? WHERE id=?`).run(v, b.id);
      }
      for (const [k, v] of Object.entries(get)) {
        db.prepare(`UPDATE nations SET ${k}=${k}-? WHERE id=?`).run(v, b.id);
        db.prepare(`UPDATE nations SET ${k}=${k}+? WHERE id=?`).run(v, a.id);
      }
    }
  }
}

// Advance the global turn once ALL living nations are ready.
function tryAdvanceTurn() {
  const nations = db.prepare('SELECT * FROM nations WHERE alive=1').all();
  if (!nations.length) return { advanced: false };
  const allReady = nations.every(n => n.turn_ready);
  if (!allReady) return { advanced: false, waiting: nations.filter(n => !n.turn_ready).map(n => n.name) };

  const world = db.prepare('SELECT * FROM world WHERE id=1').get();
  const turn = world.turn;

  processTreaties(turn);
  // Re-fetch each nation so production math sees post-treaty stockpiles
  // (treaties mutate gold/resources directly in the DB).
  for (const stale of nations) {
    const fresh = db.prepare('SELECT * FROM nations WHERE id=?').get(stale.id);
    if (fresh && fresh.alive) processNation(fresh, turn);
  }

  // reset readiness and army movement
  db.prepare('UPDATE nations SET turn_ready=0 WHERE alive=1').run();
  db.prepare('UPDATE armies SET moved=0').run();
  db.prepare('UPDATE world SET turn=turn+1 WHERE id=1').run();

  return { advanced: true, turn: turn + 1 };
}

module.exports = { processNation, tryAdvanceTurn, modifiers, hasTech, logEvent, tileOutput };
