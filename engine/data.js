// ============================================================
// Static game data. All balance lives here so it's easy to tune.
// ============================================================

// --- Resources ---------------------------------------------------
// Every nation holds a stockpile of each. Some are "flow" (consumed
// each turn), some accumulate. Gold is the universal currency.
const RESOURCES = ['food', 'timber', 'ore', 'oil', 'goods', 'gold', 'research'];

// --- Terrain -----------------------------------------------------
// Each tile has a terrain type that affects yields, movement cost,
// and combat modifiers.
const TERRAIN = {
  plains:   { name: 'Plains',   move: 1, defense: 0.0,  yields: { food: 3, timber: 0 } },
  forest:   { name: 'Forest',   move: 2, defense: 0.25, yields: { timber: 3, food: 1 } },
  hills:    { name: 'Hills',    move: 2, defense: 0.35, yields: { ore: 2, food: 1 } },
  mountain: { name: 'Mountain', move: 3, defense: 0.5,  yields: { ore: 3 } },
  coast:    { name: 'Coast',    move: 1, defense: 0.1,  yields: { food: 2, oil: 1 } },
  desert:   { name: 'Desert',   move: 1, defense: 0.0,  yields: { oil: 2 } },
};

// Special resource deposits that can sit on a tile, boosting a yield.
const DEPOSITS = {
  none:      { name: '—', bonus: {} },
  farmland:  { name: 'Fertile Soil', bonus: { food: 3 } },
  ironvein:  { name: 'Iron Vein',    bonus: { ore: 3 } },
  oilfield:  { name: 'Oil Field',    bonus: { oil: 4 } },
  oldgrowth: { name: 'Old Growth',   bonus: { timber: 3 } },
  goldlode:  { name: 'Gold Lode',    bonus: { gold: 2 } },
};

// --- Buildings ---------------------------------------------------
// Built on owned tiles. Cost is paid once; upkeep each turn; output
// each turn (often multiplying the tile's base yields).
const BUILDINGS = {
  farm:      { name: 'Farm',        cost: { gold: 50, timber: 20 },  upkeep: { gold: 1 }, produces: { food: 6 },   needsTech: null,        req: t => ['plains','coast'].includes(t) },
  lumbermill:{ name: 'Lumber Mill', cost: { gold: 50, timber: 10 },  upkeep: { gold: 1 }, produces: { timber: 6 }, needsTech: null,        req: t => ['forest','hills'].includes(t) },
  mine:      { name: 'Mine',        cost: { gold: 80, timber: 30 },  upkeep: { gold: 2 }, produces: { ore: 6 },    needsTech: null,        req: t => ['hills','mountain'].includes(t) },
  derrick:   { name: 'Oil Derrick', cost: { gold: 120, ore: 40 },   upkeep: { gold: 3 }, produces: { oil: 6 },    needsTech: 'drilling',  req: t => ['coast','desert'].includes(t) },
  factory:   { name: 'Factory',     cost: { gold: 150, ore: 60 },   upkeep: { gold: 4, ore: 3 }, produces: { goods: 8 }, needsTech: 'industry', req: () => true },
  refinery:  { name: 'Refinery',    cost: { gold: 180, ore: 50 },   upkeep: { gold: 4, oil: 3 }, produces: { goods: 6, research: 1 }, needsTech: 'chemistry', req: () => true },
  market:    { name: 'Market',      cost: { gold: 100 },            upkeep: { gold: 1 }, produces: { gold: 8 },   needsTech: null,        req: () => true },
  lab:       { name: 'Research Lab',cost: { gold: 160, goods: 30 }, upkeep: { gold: 3, goods: 2 }, produces: { research: 6 }, needsTech: 'science', req: () => true },
  barracks:  { name: 'Barracks',    cost: { gold: 100, timber: 40 },upkeep: { gold: 2 }, produces: {}, needsTech: null,        req: () => true, grants: 'recruit' },
  fort:      { name: 'Fortress',    cost: { gold: 200, ore: 80 },   upkeep: { gold: 5 }, produces: {}, needsTech: 'engineering', req: () => true, defense: 0.5 },
};

// --- Military units ----------------------------------------------
// Recruited at tiles with a barracks. Each has combat stats, a
// resource upkeep, and a build cost.
const UNITS = {
  militia:   { name: 'Militia',    cost: { gold: 30, food: 10 },            upkeep: { food: 1 },            atk: 3,  def: 4,  hp: 10, move: 2, needsTech: null },
  infantry:  { name: 'Infantry',   cost: { gold: 60, goods: 10, food: 10 }, upkeep: { food: 1, gold: 1 },   atk: 6,  def: 6,  hp: 14, move: 2, needsTech: 'infantry' },
  armor:     { name: 'Armor',      cost: { gold: 150, goods: 40, oil: 20 }, upkeep: { oil: 2, gold: 2 },    atk: 14, def: 8,  hp: 22, move: 3, needsTech: 'mechanization', bonusVs: 'infantry' },
  artillery: { name: 'Artillery',  cost: { gold: 120, goods: 30, ore: 20 }, upkeep: { gold: 2 },            atk: 16, def: 3,  hp: 12, move: 1, needsTech: 'ballistics', siege: true },
  aircraft:  { name: 'Aircraft',   cost: { gold: 250, goods: 60, oil: 40 }, upkeep: { oil: 4, gold: 3 },    atk: 18, def: 6,  hp: 14, move: 5, needsTech: 'aviation', bonusVs: 'armor' },
};

// --- Technology tree ---------------------------------------------
// Researched by spending accumulated 'research'. Prereqs gate deeper
// tech. Unlocks buildings, units, and passive bonuses.
const TECH = {
  agriculture: { name: 'Agriculture',   cost: 40,  prereq: [],               effect: 'Farms +25% food',        bonus: { farmYield: 0.25 } },
  drilling:    { name: 'Drilling',      cost: 60,  prereq: [],               effect: 'Unlocks Oil Derrick' },
  industry:    { name: 'Industry',      cost: 80,  prereq: [],               effect: 'Unlocks Factory' },
  science:     { name: 'Scientific Method', cost: 60, prereq: [],            effect: 'Unlocks Research Lab' },
  infantry:    { name: 'Infantry Doctrine', cost: 70, prereq: [],            effect: 'Unlocks Infantry' },
  engineering: { name: 'Engineering',   cost: 100, prereq: ['industry'],     effect: 'Unlocks Fortress' },
  chemistry:   { name: 'Chemistry',     cost: 120, prereq: ['drilling','industry'], effect: 'Unlocks Refinery' },
  mechanization:{ name: 'Mechanization',cost: 150, prereq: ['industry','infantry'], effect: 'Unlocks Armor' },
  ballistics:  { name: 'Ballistics',    cost: 130, prereq: ['industry'],     effect: 'Unlocks Artillery' },
  ballistics2: { name: 'Advanced Ballistics', cost: 200, prereq: ['ballistics'], effect: 'Artillery +30% attack', bonus: { artyAtk: 0.3 } },
  aviation:    { name: 'Aviation',      cost: 220, prereq: ['mechanization','chemistry'], effect: 'Unlocks Aircraft' },
  espionage:   { name: 'Espionage',     cost: 90,  prereq: ['science'],      effect: 'Unlocks spy operations' },
  logistics:   { name: 'Logistics',     cost: 110, prereq: ['engineering'],  effect: 'Army supply range +2', bonus: { supply: 2 } },
};

// --- Political factions ------------------------------------------
// Each nation has these factions; their support shifts with your
// policy choices. Low overall approval breeds unrest.
const FACTIONS = {
  labor:       { name: 'Labor Union',     cares: 'low taxes, high services' },
  business:    { name: 'Business Guild',  cares: 'low taxes, industry, trade' },
  military:    { name: 'Military Command', cares: 'high military spending, war' },
  populace:    { name: 'The Populace',    cares: 'happiness, food, peace' },
};

// --- Laws (policy toggles) ---------------------------------------
// Each law has effects and shifts faction support. Only one option
// per category is active.
const LAWS = {
  economy: {
    name: 'Economic Model',
    options: {
      free_market:  { name: 'Free Market',   effect: { goldMult: 1.15, business: 15, labor: -10 } },
      mixed:        { name: 'Mixed Economy',  effect: { goldMult: 1.0,  business: 0, labor: 0 } },
      planned:      { name: 'Planned Economy',effect: { goldMult: 0.9, prodMult: 1.15, labor: 15, business: -15 } },
    },
  },
  conscription: {
    name: 'Military Service',
    options: {
      volunteer:    { name: 'Volunteer Army', effect: { unitCost: 1.0, populace: 5, military: -5 } },
      selective:    { name: 'Selective Draft',effect: { unitCost: 0.85, populace: -5, military: 5 } },
      total:        { name: 'Total Mobilization', effect: { unitCost: 0.7, populace: -20, military: 20 } },
    },
  },
  civil: {
    name: 'Civil Liberties',
    options: {
      open:         { name: 'Open Society',   effect: { research: 1.15, unrest: -5, military: -5 } },
      balanced:     { name: 'Balanced',       effect: {} },
      security:     { name: 'Security State', effect: { unrest: 10, spyDef: 0.3, populace: -10 } },
    },
  },
};

// Government ideologies — set at founding, gives a passive lean.
const IDEOLOGIES = {
  democracy:   { name: 'Democracy',    bonus: { research: 1.1, unrest: -5 }, desc: 'Faster research, calmer populace' },
  autocracy:   { name: 'Autocracy',    bonus: { unitCost: 0.85, unrest: 5 }, desc: 'Cheaper armies, more unrest' },
  technocracy: { name: 'Technocracy',  bonus: { research: 1.2, goldMult: 0.95 }, desc: 'Strong research, weaker economy' },
  mercantile:  { name: 'Mercantile',   bonus: { goldMult: 1.15, tradeBonus: 0.25 }, desc: 'Rich treasury, better trade' },
};

module.exports = { RESOURCES, TERRAIN, DEPOSITS, BUILDINGS, UNITS, TECH, FACTIONS, LAWS, IDEOLOGIES };
