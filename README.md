# NEURAL ESCAPE

**Escape the AI. Outsmart the System. Survive Together.**

A browser-based stealth / escape game built on HTML5 Canvas and Node. You are
**NE-01**, an experimental robot that just woke up inside a research facility
controlled by **NEXUS** — an AI that has taken the doors, the cameras, the
security units and the power grid, and is now watching how you play.

The facility adapts. Keep using the same corridor and it reinforces that
corridor. Hide in one spot and it sends someone. Avoid combat and it stops
sending robots and starts placing traps.

---

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Controls](#controls)
- [Game modes](#game-modes)
- [Architecture](#architecture)
- [Project structure](#project-structure)
- [How the systems work](#how-the-systems-work)
- [Multiplayer](#multiplayer)
- [Testing](#testing)
- [Deployment](#deployment)
- [Future improvements](#future-improvements)

---

## Features

| | |
|---|---|
| **6 game modes** | Campaign, Co-op, PvP, AI Hunter, Training, Daily Challenge |
| **Procedural maps** | BSP generation with a lock/key pass and a proven-solvable guarantee |
| **Real enemy AI** | 7-state FSM, vision cones, line of sight, hearing, A* navigation, movement prediction |
| **Adaptive director** | NEXUS profiles your behaviour and spends one counter-measure at a time |
| **5-phase boss** | NEXUS PRIME changes the rules each phase, ending in a facility collapse |
| **4 puzzle types** | Terminal cipher, power sequencer, circuit reroute, two-player authorisation |
| **Authoritative multiplayer** | Server simulates; clients predict and reconcile |
| **Progression** | 40 levels, unlocks abilities/classes/cosmetics — never raw power |
| **Fog of war** | Per-tile visibility ray cast; explored geometry persists on the minimap |
| **Zero binary assets** | All art is Canvas primitives, all audio is synthesised via Web Audio |

---

## Quick start

Requires **Node 18+** (developed on Node 24).

```bash
npm install
```

```bash
npm start
```

Then open **<http://localhost:3000>**.

For auto-restart during development:

```bash
npm run dev
```

To change the port:

```bash
PORT=8080 npm start
```

> Single-player, Training, AI Hunter and the Daily Challenge run entirely in the
> browser and work even if the server drops. Only Co-op and PvP need the uplink;
> the menu shows connection status and degrades gracefully.

---

## Controls

| Key | Action |
|---|---|
| `W A S D` / arrows | Move |
| `SHIFT` | Sprint (drains stamina, makes noise) |
| `SPACE` | Dash |
| `E` | Interact — open, hack (hold), loot, revive |
| `Q` | Class ability |
| `F` | Stealth (once unlocked) |
| `R` | Melee |
| `1` – `4` | Use inventory item |
| `TAB` | Full map |
| `ESC` | Pause |

Hacking is **hold** `E`. Terminals open a puzzle; the facility keeps running
while you solve it.

---

## Game modes

**Single Player** — five story sectors, each introducing one system.

1. `RESEARCH LAB` — movement, doors, access cards
2. `SERVER ROOM` — terminals and hacking
3. `SECURITY ZONE` — cameras, lockdowns, Sentinels
4. `ROBOT FACTORY` — hazards, Nexus Agents that predict your route
5. `AI CORE` — NEXUS PRIME, five phases, collapse escape

**Co-op** (2–4) — shared objectives, downed-and-revive, doors that physically
require two operatives. Everyone must reach extraction.

**PvP Escape Race** (2–8) — one lift, three key fragments, and four sabotage
options (lock a rival's door, reveal their position, drop a trap, spike the
alert level). Sabotage costs energy cells, so interfering has a real price.

**AI Hunter** — solo versus a NEXUS with direct control of doors, traps and
lockdowns. Four difficulties that change *behaviour*, not just numbers.

**Training** — safe sandbox with guided objectives.

**Daily Challenge** — the date seeds the map, so every player worldwide gets an
identical facility for 24 hours.

---

## Architecture

The central decision: **the simulation is shared code that runs unchanged in
both the browser and Node.**

```
                    shared/sim/  ← the only gameplay rules that exist
                         │
        ┌────────────────┴────────────────┐
        │                                 │
   BROWSER (client/)                 SERVER (server/)
   authority: true   ← single player
   authority: false  ← multiplayer prediction
        │                                 │
   renders a Match              simulates the Match
   sends intent  ──────────────▶  validates + decides
   applies snapshot ◀────────────  broadcasts truth
```

Because both sides import the *same files*, there is no "server version" of a
rule that can drift from the "client version". A multiplayer client rebuilds the
real world from the seed and renders an actual simulation, then lets snapshots
correct it — rather than interpolating disembodied positions.

**Data flow within a frame:**

```
InputManager ─▶ input packet ─▶ Match.setInput()
                                     │
                          Match.update(dt)
                     ┌───────────────┼───────────────┐
                  World          Enemies          NEXUS
              doors/objects    FSM + A*       observe/adapt
                     └───────────────┼───────────────┘
                              event queue
                                     │
             ┌───────────────────────┼──────────────────┐
         Renderer                   HUD               Audio
        (never mutates)         (DOM, diffed)     (synthesised)
```

Rendering never mutates simulation state. UI never reads private simulation
internals. Audio and networking are both replaceable without touching gameplay.

---

## Project structure

```
NEURAL-ESCAPE/
├── shared/                    imported by BOTH client and server
│   ├── constants.js           enums only
│   ├── gameConfig.js          every tunable number, one file
│   ├── rng.js                 seeded deterministic RNG
│   ├── utils.js               maths helpers
│   ├── pathfinding.js         A* + heap, line of sight, flood fill
│   ├── mapgen.js              BSP generation + solvability proof
│   ├── messages.js            wire protocol + NEXUS dialogue
│   └── sim/
│       ├── match.js           orchestrator — the game core
│       ├── world.js           runtime map: doors, objects, collision
│       ├── player.js          movement, stamina, abilities, inventory
│       ├── enemy.js           senses + finite state machine + A*
│       ├── nexus.js           adaptive director
│       ├── alert.js           facility alert level
│       ├── objectives.js      declarative objective tracking
│       ├── puzzles.js         four puzzle types
│       └── boss.js            NEXUS PRIME, five phases
│
├── client/
│   ├── index.html
│   ├── css/                   style · menu · game · hud
│   └── js/
│       ├── main.js            composition root
│       ├── core/              engine · input · camera · audio · save · progression
│       ├── render/            renderer · fx · minimap
│       ├── ui/                hud · menu · puzzleUI
│       ├── modes/             gameController
│       └── net/               multiplayer
│
├── server/
│   ├── server.js              Express + Socket.IO
│   ├── game/                  matchRunner · validation · leaderboard
│   ├── rooms/                 room · roomManager
│   └── networking/            socketHandlers
│
└── tools/                     testmap · testmatch · testnet
```

---

## How the systems work

### Map generation is proven solvable, not hoped-solvable

BSP splitting produces rooms; sibling connection produces a corridor **tree**.
Because the graph is a tree, locking is tractable: locks are placed along the
spawn→exit path in order, and each room is assigned a **zone** — the region
reachable after opening locks `1..N` but not `N+1`. Lock `N`'s key is placed in
zone `N-1`, which is by construction reachable before you need it.

Generation then *proves* it by replaying the map the way a player experiences
it — collect reachable items, open the doors those items afford, repeat — and
retries with a derived seed if the exit is unreachable. A guaranteed fallback
unlocks everything rather than ever shipping a dead map.

> Measured: **360 maps across all 9 level configs — 0 unsolvable, 0 fallbacks,
> ~1 ms/map.** Run `node tools/testmap.js` to reproduce.

### Enemy AI is deterministic, not machine learning

```
PATROL ──▶ DETECT ──▶ CHASE ──▶ ATTACK
   ▲          │          │
   │          ▼          ▼
RETURN ◀──── SEARCH ◀────┘
```

Detection is a **meter**, not a switch — breaking line of sight in time saves
you. Robots have real senses (vision cone + LOS + hearing radius that scales
with your noise), remember where they last saw you, and search a *prediction* of
where you kept going. Hunters and Nexus Agents extrapolate velocity to cut
corners rather than trailing behind you.

### NEXUS adapts legibly

The director samples behaviour into five counters — room heat, still time,
sprint ratio, combat ratio, hack count — then every ~22 s spends **one** action
on whichever is most extreme:

| Behaviour | Response |
|---|---|
| Camping | Dispatches a Hunter to your position |
| Favourite corridor | Reinforces that room with a Sentinel/Agent |
| Constant sprinting | Applies heat drain — stamina pressure |
| Avoiding combat | Places traps on your projected route instead of sending robots |
| High alert | Feeds your last position to every unit |

One action at a time, on a visible cooldown, with a line of dialogue explaining
itself. That is what makes it feel intelligent rather than random.

### Scoring and progression

Score rewards speed, stealth and completeness; it penalises time, deaths,
detections and damage. XP unlocks **abilities, classes and cosmetics — never
stats**, so PvP stays skill-based regardless of level.

---

## Multiplayer

The server is authoritative. Clients send **intent**; the server decides
**outcome**.

- `MatchRunner` ticks the match at 30 Hz and broadcasts snapshots at 15 Hz.
- Clients predict local movement and reconcile — drift under 70 px keeps the
  local prediction, beyond that the server position wins.
- Puzzles run client-side for responsiveness, then the server independently
  verifies you were standing at that terminal and did not solve it impossibly
  fast.
- Rate limiting is a token bucket per socket; inputs are exempt, actions are not.
- Disconnects **suspend** rather than delete: the operative is downed and the
  slot is held for 30 s so a dropped connection can rejoin the live match.
- Score submissions are bounds-checked before they can touch a leaderboard.

**Playing together locally:** start the server, then have everyone on the same
network open `http://<your-lan-ip>:3000`. One player creates a room and shares
the six-character code.

Leaderboards persist to `data/leaderboard.json`. That is deliberate — the game
does not need a database yet, and `server/game/leaderboard.js` is the seam where
one would go.

---

## Testing

Three harnesses, no framework required:

```bash
node tools/testmap.js 40
```
Generates 40 seeds × 9 level configs and asserts every map is solvable.

```bash
node tools/testmatch.js
```
Runs full headless matches in all modes with scripted bot input, plus a
snapshot round-trip check.

```bash
node tools/testnet.js
```
End-to-end co-op against a **running server** — room creation, join validation,
host permissions, countdown, snapshot streaming, server-side movement,
disconnect survival, leaderboard writes and cheat rejection. *(Start the server
first.)* — **20/20**

```bash
node tools/testpvp.js
```
End-to-end PvP Escape Race — 8-slot rooms, solo-race rejection, sabotage firing
and validation, shared world state between racers, key-fragment objectives.
*(Start the server first.)* — **15/15**

> If a test reports stale values, you are probably talking to an older server
> process still holding port 3000. Check `uptime` in `/api/health`.

---

## Deployment

The app is a plain Node server with no build step.

```bash
PORT=3000 NODE_ENV=production npm start
```

Any host that runs Node and allows WebSockets works — Railway, Render, Fly.io,
a VPS. Behind a reverse proxy, forward the `Upgrade`/`Connection` headers so
Socket.IO can use WebSocket transport rather than falling back to polling.

Set `CORS_ORIGIN` to your domain in production instead of the permissive default.

---

## Future improvements

Honest list of what is *not* here yet:

- **Mobile controls.** Layout is responsive; there is no touch input scheme.
- **Reconnect UX.** The server holds the slot; the client does not yet
  auto-rejoin the room code on reconnect.
- **Database.** Leaderboards are a JSON file. Fine at this scale, not at scale.
- **Spectating.** Eliminated PvP players return to the lobby rather than
  watching.
- **Voice/text chat.** The protocol carries chat; there is no UI for it.
- **More campaign content.** Five sectors is a complete arc, not a long game.
- **GenAI NEXUS.** The dialogue is a curated pool. Wiring it to a language model
  would go **through the backend** — an API key must never reach browser
  JavaScript.

---

## Credits

Built as a complete original project. No third-party art, audio or game assets —
everything visual is drawn with Canvas primitives and all sound is synthesised
at runtime with the Web Audio API. Runtime dependencies are Express and
Socket.IO only.

MIT licensed.
