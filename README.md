# Nation Forge

A deep, multiplayer country-management strategy game. Found a nation on a shared
tile world, build an economy, research technology, manage domestic politics, wage
war, and outmaneuver rivals through diplomacy and espionage. Turns advance
manually — the world only moves forward when every living nation has ended its turn.

## Stack
- **Backend:** Node + Express + better-sqlite3 (a modular game engine under `engine/`)
- **Frontend:** single-file `public/index.html` (no build step) with an interactive map
- **Persistence:** SQLite file (WAL mode)

## Running locally
```bash
npm install
npm start           # serves on http://localhost:3000
```
Open the URL, found a nation (name, leader, ideology), and save the ID + token it
gives you — that's how you resume command later. Open the same URL in another
browser/incognito window to add more nations to the same world.

## The world
- A 16x12 grid of tiles. Each tile has **terrain** (plains, forest, hills, mountain,
  coast, desert) affecting yields, movement cost, and combat, and sometimes a
  **resource deposit** (fertile soil, iron vein, oil field, old growth, gold lode).
- You start with a capital (auto-built Market), its neighboring tiles, and a small
  militia. Expand by **claiming** adjacent unowned tiles (40 gold each).

## Systems

### Economy & resources
Seven resources — food, timber, ore, oil, goods, gold, research. Buildings on tiles
produce them each turn and cost upkeep: Farm, Lumber Mill, Mine, Oil Derrick,
Factory, Refinery, Market, Research Lab, Barracks, Fortress. Higher-tier buildings
form supply chains (e.g. Factory turns ore into goods; goods feed labs and taxes).
Shortages clamp to zero and drive up unrest.

### Technology
A 13-tech tree with prerequisites. Research accumulates each turn and flows into your
current project. Techs unlock buildings, units, and passive bonuses (e.g. Drilling ->
Oil Derrick, Mechanization -> Armor, Advanced Ballistics -> +30% artillery attack).

### Domestic politics
Four factions (Labor, Business, Military, Populace) whose support shifts with the laws
you enact across three categories (Economic Model, Military Service, Civil Liberties).
Set your tax rate, watch happiness and unrest, and keep approval high — unrest above
85% triggers rebellions that tear provinces away from you. Your founding **ideology**
(Democracy, Autocracy, Technocracy, Mercantile) gives a permanent lean.

### Military
Five unit types — Militia, Infantry, Armor, Artillery, Aircraft — each with attack,
defense, HP, movement, upkeep, and tech requirements. Recruit at a tile with a
Barracks. Armies move a few tiles per turn (terrain slows them); attacking an enemy
tile resolves a battle weighing attack/defense, terrain, fortifications, and a little
luck. Wipe out the defenders to capture the tile; reduce a nation to zero tiles to
eliminate it.

### Diplomacy & espionage
Set relations (neutral, allied, war) with other nations and propose per-turn **trade
treaties** the other side must accept. Research Espionage to train agents, deploy them
into rival nations, and run operations: reconnaissance, steal tech, sabotage buildings,
or incite unrest — each risking your agent's cover.

## Turn flow
Everything you do (build, research, recruit, move, diplomacy) happens immediately, but
production, upkeep, research progress, treaty flows, and politics resolve only when the
turn advances. Click **End Turn**; once all living nations are ready, the world ticks
forward one turn.

## Deploying to Railway
1. Push this folder to a repo and create a Railway project from it.
2. Railway auto-detects Node and runs `npm start`; it sets `PORT` automatically.
3. For persistence, add a **Volume** and set `DB_PATH` to a path on it
   (e.g. `/data/nationforge.db`) so the SQLite file survives redeploys.

## Project layout
```
server.js            Express app + all API routes
engine/
  data.js            All static game data & balance (terrain, buildings, units, tech, laws)
  db.js              SQLite schema & connection
  world.js           World generation + shared helpers
  turn.js            Turn resolution: production, upkeep, research, politics
  combat.js          Battle resolution & espionage operations
public/index.html    Full single-file client (map, panels, turn control)
```
Balance lives entirely in `engine/data.js` — tweak numbers there without touching logic.
