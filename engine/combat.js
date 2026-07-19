const db = require('./db');
const { UNITS, TERRAIN, BUILDINGS } = require('./data');
const { logEvent, modifiers, hasTech } = require('./turn');
const { clamp, now, uid } = require('./world');

function armyStrength(armyId, side, terrainDef, m) {
  const units = db.prepare('SELECT * FROM army_units WHERE army_id=?').all(armyId);
  let atk = 0, def = 0, hp = 0, comp = {};
  for (const u of units) {
    const s = UNITS[u.unit];
    let a = s.atk, d = s.def;
    if (u.unit === 'artillery' && m) a *= (1 + (m.artyAtk || 0));
    atk += a * u.count;
    def += d * u.count * (1 + (side === 'defender' ? terrainDef : 0));
    hp += u.hp * u.count;
    comp[u.unit] = (comp[u.unit] || 0) + u.count;
  }
  return { atk, def, hp, comp, units };
}

// Apply casualties proportionally to an army; delete emptied armies.
function applyLosses(armyId, lossFraction) {
  const units = db.prepare('SELECT * FROM army_units WHERE army_id=?').all(armyId);
  let survivors = 0;
  for (const u of units) {
    const killed = Math.round(u.count * lossFraction);
    const remain = Math.max(0, u.count - killed);
    if (remain <= 0) db.prepare('DELETE FROM army_units WHERE army_id=? AND unit=?').run(armyId, u.unit);
    else db.prepare('UPDATE army_units SET count=? WHERE army_id=? AND unit=?').run(remain, armyId, u.unit);
    survivors += remain;
  }
  if (survivors === 0) db.prepare('DELETE FROM armies WHERE id=?').run(armyId);
  return survivors;
}

// Resolve a battle when an attacker moves onto a tile with a defender
// or an enemy building/tile.
function resolveBattle(attackerArmyId, x, y, turn) {
  const atkArmy = db.prepare('SELECT * FROM armies WHERE id=?').get(attackerArmyId);
  const attacker = db.prepare('SELECT * FROM nations WHERE id=?').get(atkArmy.nation_id);
  const tile = db.prepare('SELECT * FROM tiles WHERE x=? AND y=?').get(x, y);
  const terr = TERRAIN[tile.terrain];
  let terrainDef = terr.defense;
  if (tile.building && BUILDINGS[tile.building].defense) terrainDef += BUILDINGS[tile.building].defense;

  const mAtk = modifiers(attacker);
  const defArmies = db.prepare('SELECT * FROM armies WHERE x=? AND y=? AND nation_id!=?')
    .all(x, y, attacker.id).filter(a => {
      const rel = getStatus(attacker.id, a.nation_id);
      return rel === 'war';
    });

  // No defending army — capture attempt
  if (!defArmies.length) {
    if (tile.owner && tile.owner !== attacker.id && getStatus(attacker.id, tile.owner) === 'war') {
      const prevOwner = tile.owner;
      db.prepare('UPDATE tiles SET owner=?, building_hp=100 WHERE x=? AND y=?').run(attacker.id, x, y);
      db.prepare('UPDATE armies SET x=?, y=? WHERE id=?').run(x, y, attackerArmyId);
      logEvent(attacker.id, turn, 'conquest', `Captured undefended tile (${x},${y}).`);
      logEvent(prevOwner, turn, 'loss', `Lost tile (${x},${y}) to ${attacker.name}.`);
      checkElimination(prevOwner, turn);
      return { type: 'capture', winner: attacker.id, x, y };
    }
    // Moving onto unowned wilderness or your own land: just occupy it.
    // Empty land is only *claimed* (owned) via the paid /api/claim route.
    db.prepare('UPDATE armies SET x=?, y=? WHERE id=?').run(x, y, attackerArmyId);
    return { type: 'move', x, y };
  }

  const defender = db.prepare('SELECT * FROM nations WHERE id=?').get(defArmies[0].nation_id);
  const mDef = modifiers(defender);
  const A = armyStrength(attackerArmyId, 'attacker', terrainDef, mAtk);
  // combine all defending armies on the tile
  let D = { atk: 0, def: 0, hp: 0, comp: {}, ids: [] };
  for (const da of defArmies) {
    const s = armyStrength(da.id, 'defender', terrainDef, mDef);
    D.atk += s.atk; D.def += s.def; D.hp += s.hp; D.ids.push(da.id);
    for (const [k, v] of Object.entries(s.comp)) D.comp[k] = (D.comp[k] || 0) + v;
  }

  // Combined-arms bonus: presence of counters vs enemy composition
  const roll = () => 0.8 + Math.random() * 0.4;
  const atkPower = (A.atk + A.def * 0.3) * roll();
  const defPower = (D.def + D.atk * 0.3) * roll();
  const total = atkPower + defPower;
  const atkShare = atkPower / total;

  // Losses inversely proportional to power share
  const atkLoss = clamp((1 - atkShare) * 0.7, 0.05, 0.9);
  const defLoss = clamp(atkShare * 0.7, 0.05, 0.9);

  const atkSurv = applyLosses(attackerArmyId, atkLoss);
  let defSurv = 0;
  for (const id of D.ids) defSurv += applyLosses(id, defLoss);

  const attackerWins = atkShare > 0.5 && defSurv === 0;
  let captured = false;
  if (defSurv === 0 && atkSurv > 0) {
    // take the tile
    if (tile.owner && tile.owner !== attacker.id) {
      const prevOwner = tile.owner;
      db.prepare('UPDATE tiles SET owner=?, building_hp=60 WHERE x=? AND y=?').run(attacker.id, x, y);
      captured = true;
      logEvent(prevOwner, turn, 'loss', `${attacker.name} overran your tile at (${x},${y}).`);
      checkElimination(prevOwner, turn);
    }
    db.prepare('UPDATE armies SET x=?, y=? WHERE id=?').run(x, y, attackerArmyId);
  }

  logEvent(attacker.id, turn, 'battle',
    `Battle at (${x},${y}) vs ${defender.name}: ${attackerWins ? 'VICTORY' : (atkSurv ? 'stalemate' : 'DEFEAT')}. ` +
    `You lost ~${Math.round(atkLoss*100)}% of the army.`);
  logEvent(defender.id, turn, 'battle',
    `Defended (${x},${y}) against ${attacker.name}: ${defSurv ? 'held/repelled' : 'LOST'}. ` +
    `You lost ~${Math.round(defLoss*100)}%.`);

  return {
    type: 'battle', attackerWins, captured,
    atkLoss: Math.round(atkLoss*100), defLoss: Math.round(defLoss*100),
    atkSurvivors: atkSurv, defSurvivors: defSurv,
  };
}

function getStatus(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const r = db.prepare('SELECT status FROM relations WHERE a=? AND b=?').get(x, y);
  return r ? r.status : 'neutral';
}

function checkElimination(nid, turn) {
  const tiles = db.prepare('SELECT COUNT(*) c FROM tiles WHERE owner=?').get(nid).c;
  if (tiles === 0) {
    db.prepare('UPDATE nations SET alive=0 WHERE id=?').run(nid);
    const n = db.prepare('SELECT name FROM nations WHERE id=?').get(nid);
    logEvent(nid, turn, 'defeat', `${n.name} has been eliminated from the world.`);
  }
}

// ---------------- Espionage ----------------
const SPY_OPS = {
  recon:    { name: 'Reconnaissance', coverCost: 10, desc: 'Reveal target resources & armies' },
  steal:    { name: 'Steal Tech',     coverCost: 35, desc: 'Copy a random tech you lack' },
  sabotage: { name: 'Sabotage',       coverCost: 40, desc: 'Damage a random enemy building' },
  incite:   { name: 'Incite Unrest',  coverCost: 30, desc: '+15 unrest in target nation' },
};

function runSpyOp(owner, spyId, op, turn) {
  const spy = db.prepare('SELECT * FROM spies WHERE id=? AND owner=?').get(spyId, owner.id);
  if (!spy) return { error: 'spy not found' };
  if (spy.location === 'home') return { error: 'spy must be deployed to a target nation' };
  const target = db.prepare('SELECT * FROM nations WHERE id=?').get(spy.location);
  if (!target) return { error: 'target gone' };
  const def = SPY_OPS[op];
  if (!def) return { error: 'unknown op' };

  const mDef = modifiers(target);
  // detection chance rises with target spyDef and op risk
  const detectChance = clamp(0.15 + (def.coverCost / 200) + (mDef.spyDef || 0), 0, 0.9);
  const detected = Math.random() < detectChance;

  let result = { op: def.name, detected };
  if (!detected) {
    switch (op) {
      case 'recon':
        result.intel = {
          gold: Math.round(target.gold), goods: Math.round(target.goods),
          oil: Math.round(target.oil), unrest: Math.round(target.unrest),
          armies: db.prepare('SELECT COUNT(*) c FROM armies WHERE nation_id=?').get(target.id).c,
        };
        break;
      case 'steal': {
        const theirs = db.prepare('SELECT tech FROM techs WHERE nation_id=?').all(target.id).map(r => r.tech);
        const mine = db.prepare('SELECT tech FROM techs WHERE nation_id=?').all(owner.id).map(r => r.tech);
        const stealable = theirs.filter(t => !mine.includes(t));
        if (stealable.length) {
          const t = stealable[Math.floor(Math.random() * stealable.length)];
          db.prepare('INSERT OR IGNORE INTO techs (nation_id,tech) VALUES (?,?)').run(owner.id, t);
          result.stolen = t;
        } else result.stolen = null;
        break;
      }
      case 'sabotage': {
        const blds = db.prepare("SELECT x,y FROM tiles WHERE owner=? AND building IS NOT NULL").all(target.id);
        if (blds.length) {
          const t = blds[Math.floor(Math.random() * blds.length)];
          db.prepare('UPDATE tiles SET building=NULL WHERE x=? AND y=?').run(t.x, t.y);
          result.sabotaged = `${t.x},${t.y}`;
        }
        break;
      }
      case 'incite':
        db.prepare('UPDATE nations SET unrest=MIN(100,unrest+15) WHERE id=?').run(target.id);
        result.unrestAdded = 15;
        break;
    }
  }

  const newCover = clamp(spy.cover - def.coverCost - (detected ? 40 : 0), 0, 100);
  if (newCover <= 0) {
    db.prepare('DELETE FROM spies WHERE id=?').run(spyId);
    result.spyLost = true;
    logEvent(owner.id, turn, 'spy', `Your spy in ${target.name} was captured during ${def.name}.`);
    logEvent(target.id, turn, 'spy', `Counter-intelligence caught a foreign spy running ${def.name}.`);
  } else {
    db.prepare('UPDATE spies SET cover=? WHERE id=?').run(newCover, spyId);
    if (detected) logEvent(target.id, turn, 'spy', `Foreign agents attempted ${def.name} — thwarted.`);
    else logEvent(owner.id, turn, 'spy', `Operation ${def.name} in ${target.name} succeeded.`);
  }
  return result;
}

module.exports = { resolveBattle, getStatus, checkElimination, runSpyOp, SPY_OPS, armyStrength };
