/**
 * shared/gameConfig.js
 * Every tunable number in Neural Escape. Client and server import the same file
 * so simulation stays consistent on both sides.
 */

import { ABILITY, DIFFICULTY, ENEMY_TYPE, ITEM, PLAYER_CLASS } from './constants.js';

export const TILE_SIZE = 32;

export const WORLD = {
  tileSize: TILE_SIZE,
  friction: 0.82
};

export const NET = {
  tickRate: 30,          // server simulation ticks per second
  snapshotRate: 15,      // snapshots broadcast per second
  inputRate: 30,         // client input sends per second
  interpDelayMs: 100,    // render remote players this far in the past
  reconnectWindowMs: 30000,
  maxRoomSize: { CO_OP: 4, PVP: 8 },
  minRoomSize: { CO_OP: 1, PVP: 2 }
};

export const PLAYER = {
  radius: 10,
  speed: 160,             // px/sec walking
  sprintMultiplier: 1.8,
  maxHealth: 100,
  maxStamina: 100,
  maxEnergy: 100,
  staminaDrain: 17,       // per second while sprinting
  staminaRegen: 27,       // per second while not sprinting
  staminaRegenDelay: 0.35, // seconds after sprint stops
  energyRegen: 9,
  interactRange: 52,
  reviveRange: 50,
  reviveTime: 2.0,
  downedDuration: 35,     // seconds until a downed player dies
  downedHealth: 50,       // health restored on revive
  invulnerableAfterHit: 1.0,
  noiseWalk: 75,          // radius in px that enemies can "hear"
  noiseSprint: 180,
  noiseCrouch: 40,
  meleeDamage: 32,
  meleeRange: 38,
  meleeCooldown: 0.5,
  hazardDamage: 10        // per second standing on hazard tiles
};

export const CLASSES = {
  [PLAYER_CLASS.HACKER]: {
    name: 'Hacker',
    ability: ABILITY.NEURAL_HACK,
    color: '#39d0ff',
    blurb: 'Cracks security doors and advanced terminals at double speed.',
    modifiers: { hackSpeed: 2.0, maxHealth: 110, speed: 1.0, detectionRadius: 1.0 }
  },
  [PLAYER_CLASS.ENGINEER]: {
    name: 'Engineer',
    ability: ABILITY.REPAIR,
    color: '#ffc23d',
    blurb: 'Restores disabled systems, generators and downed equipment.',
    modifiers: { hackSpeed: 1.2, maxHealth: 125, speed: 1.0, detectionRadius: 1.0 }
  },
  [PLAYER_CLASS.SCOUT]: {
    name: 'Scout',
    ability: ABILITY.SCAN,
    color: '#66ff9e',
    blurb: 'Fastest unit. Reveals enemies and loot through walls.',
    modifiers: { hackSpeed: 0.9, maxHealth: 105, speed: 1.18, detectionRadius: 0.8 }
  },
  [PLAYER_CLASS.TANK]: {
    name: 'Tank',
    ability: ABILITY.EMP,
    color: '#ff5f8d',
    blurb: 'Heavy chassis. Disables robots and absorbs punishment.',
    modifiers: { hackSpeed: 0.7, maxHealth: 175, speed: 0.93, detectionRadius: 1.1 }
  }
};

export const ABILITIES = {
  [ABILITY.DASH]: {
    name: 'Dash', key: 'SPACE', cooldown: 2.2, energy: 12, duration: 0.18,
    power: 720, unlockLevel: 1, color: '#39d0ff',
    desc: 'Burst of speed. Ignores stamina cost.'
  },
  [ABILITY.EMP]: {
    name: 'EMP', key: 'Q', cooldown: 14, energy: 40, duration: 5.0,
    radius: 190, unlockLevel: 4, color: '#b96bff',
    desc: 'Disables every robot in range.'
  },
  [ABILITY.SCAN]: {
    name: 'Scan', key: 'Q', cooldown: 9, energy: 22, duration: 6.0,
    radius: 520, unlockLevel: 2, color: '#66ff9e',
    desc: 'Reveals enemies, loot and objectives through walls.'
  },
  [ABILITY.NEURAL_HACK]: {
    name: 'Neural Hack', key: 'Q', cooldown: 18, energy: 35, duration: 8.0,
    unlockLevel: 8, color: '#39d0ff',
    desc: 'Instant terminal breach and silent security bypass.'
  },
  [ABILITY.STEALTH]: {
    name: 'Stealth', key: 'F', cooldown: 20, energy: 45, duration: 6.0,
    unlockLevel: 6, color: '#8b9dc3',
    desc: 'Detection radius cut by 75%.'
  },
  [ABILITY.REPAIR]: {
    name: 'Repair', key: 'Q', cooldown: 12, energy: 30, duration: 0,
    radius: 120, unlockLevel: 1, color: '#ffc23d',
    desc: 'Restores a disabled system or heals a teammate for 35.'
  }
};

export const ITEMS = {
  [ITEM.ACCESS_CARD]: { name: 'Access Card', stack: 6, color: '#39d0ff', consumable: true, desc: 'Opens one locked door.' },
  [ITEM.ENERGY_CELL]: { name: 'Energy Cell', stack: 6, color: '#b96bff', consumable: true, desc: 'Restores 50 energy.' },
  [ITEM.MED_KIT]: { name: 'Med Kit', stack: 4, color: '#66ff9e', consumable: true, desc: 'Restores 45 health.' },
  [ITEM.EMP_DEVICE]: { name: 'EMP Charge', stack: 4, color: '#ff5f8d', consumable: true, desc: 'Disables nearby robots for 5s.' },
  [ITEM.DATA_CHIP]: { name: 'Data Chip', stack: 12, color: '#ffc23d', consumable: false, desc: 'Score and XP. NEXUS wants these back.' },
  [ITEM.KEY_FRAGMENT]: { name: 'Key Fragment', stack: 8, color: '#ffffff', consumable: false, desc: 'Assemble to unlock the extraction lift.' }
};

export const ENEMIES = {
  [ENEMY_TYPE.GUARDIAN]: {
    name: 'Guardian', radius: 12, speed: 70, chaseSpeed: 112, health: 50, damage: 8,
    attackRange: 30, attackCooldown: 1.3, viewDistance: 200, fov: 75, hearing: 115,
    loseSightTime: 2.2, searchTime: 5, color: '#ff5f8d', xp: 12, score: 60
  },
  [ENEMY_TYPE.HUNTER]: {
    name: 'Hunter', radius: 12, speed: 88, chaseSpeed: 148, health: 70, damage: 11,
    attackRange: 34, attackCooldown: 1.1, viewDistance: 255, fov: 88, hearing: 195,
    loseSightTime: 3.5, searchTime: 9, color: '#ff8a3d', xp: 22, score: 120,
    predicts: true
  },
  [ENEMY_TYPE.SENTINEL]: {
    name: 'Sentinel', radius: 14, speed: 56, chaseSpeed: 98, health: 105, damage: 13,
    attackRange: 40, attackCooldown: 1.6, viewDistance: 300, fov: 105, hearing: 155,
    loseSightTime: 3.0, searchTime: 7, color: '#b96bff', xp: 30, score: 180,
    alerts: true, cameraLink: true
  },
  [ENEMY_TYPE.NEXUS_AGENT]: {
    name: 'Nexus Agent', radius: 13, speed: 100, chaseSpeed: 162, health: 90, damage: 15,
    attackRange: 36, attackCooldown: 1.0, viewDistance: 275, fov: 100, hearing: 225,
    loseSightTime: 4.5, searchTime: 11, color: '#39d0ff', xp: 45, score: 260,
    predicts: true, intercepts: true, trapper: true
  },
  [ENEMY_TYPE.NEXUS_PRIME]: {
    name: 'NEXUS PRIME', radius: 34, speed: 66, chaseSpeed: 112, health: 1100, damage: 18,
    attackRange: 70, attackCooldown: 1.6, viewDistance: 900, fov: 360, hearing: 900,
    loseSightTime: 999, searchTime: 999, color: '#ff2d6f', xp: 500, score: 3000,
    boss: true
  }
};

export const DIFFICULTY_SETTINGS = {
  [DIFFICULTY.EASY]: {
    label: 'Easy', enemyCountMul: 0.5, enemySpeedMul: 0.78, enemyDamageMul: 0.5,
    detectionMul: 0.62, adaptRate: 0.3, eventIntervalMul: 2.0, scoreMul: 0.7,
    nexusAggression: 0.22
  },
  [DIFFICULTY.NORMAL]: {
    label: 'Normal', enemyCountMul: 0.8, enemySpeedMul: 0.92, enemyDamageMul: 0.72,
    detectionMul: 0.82, adaptRate: 0.75, eventIntervalMul: 1.35, scoreMul: 1.0,
    nexusAggression: 0.42
  },
  [DIFFICULTY.HARD]: {
    label: 'Hard', enemyCountMul: 1.05, enemySpeedMul: 1.04, enemyDamageMul: 1.0,
    detectionMul: 1.02, adaptRate: 1.25, eventIntervalMul: 0.95, scoreMul: 1.45,
    nexusAggression: 0.68
  },
  [DIFFICULTY.NIGHTMARE]: {
    label: 'Nightmare', enemyCountMul: 1.35, enemySpeedMul: 1.16, enemyDamageMul: 1.3,
    detectionMul: 1.28, adaptRate: 1.9, eventIntervalMul: 0.68, scoreMul: 2.0,
    nexusAggression: 0.88
  }
};

export const ALERT_CONFIG = {
  decayPerSecond: 7.0,          // heat lost per second when unseen
  heatPerSighting: 20,
  heatPerNoise: 4,
  heatPerHack: 9,
  heatPerKill: 13,
  thresholds: [0, 32, 60, 82, 99],  // heat needed for each ALERT level
  speedBoost: [1.0, 1.03, 1.08, 1.16, 1.24],
  viewBoost: [1.0, 1.05, 1.12, 1.25, 1.4],
  blackoutDuration: 10
};

export const NEXUS = {
  observeInterval: 2.0,      // seconds between behaviour samples
  adaptInterval: 32,         // seconds between adaptation decisions
  corridorMemory: 90,        // samples kept for heatmap
  tauntCooldown: 16,
  hunterSpawnCooldown: 75,
  maxAdaptiveSpawns: 3,
  trapCooldown: 50
};

export const PROGRESSION = {
  xpCurveBase: 120,
  xpCurvePow: 1.38,
  maxLevel: 40,
  unlocks: [
    { level: 1, type: 'ability', id: ABILITY.DASH, label: 'Dash' },
    { level: 3, type: 'cosmetic', id: 'trail_cyan', label: 'Cyan Thruster Trail' },
    { level: 2, type: 'ability', id: ABILITY.SCAN, label: 'Scan' },
    { level: 1, type: 'class', id: PLAYER_CLASS.SCOUT, label: 'Scout Class' },
    { level: 4, type: 'ability', id: ABILITY.EMP, label: 'EMP' },
    { level: 1, type: 'class', id: PLAYER_CLASS.TANK, label: 'Tank Class' },
    { level: 6, type: 'ability', id: ABILITY.STEALTH, label: 'Stealth' },
    { level: 18, type: 'cosmetic', id: 'chassis_ghost', label: 'Ghost Chassis' },
    { level: 8, type: 'ability', id: ABILITY.NEURAL_HACK, label: 'Neural Hack' },
    { level: 25, type: 'cosmetic', id: 'trail_void', label: 'Void Thruster Trail' },
    { level: 30, type: 'cosmetic', id: 'chassis_prime', label: 'Prime Chassis' }
  ],
  xp: {
    escape: 400,
    levelClear: 220,
    objective: 60,
    puzzle: 45,
    dataChip: 15,
    revive: 50,
    bossPhase: 150,
    undetectedBonus: 180
  }
};

export const SCORE = {
  base: 1000,
  perSecondPenalty: 2,
  perDeathPenalty: 180,
  perDetectionPenalty: 20,
  perDamageTakenPenalty: 2,
  perEnemyKill: 60,
  perItem: 25,
  perPuzzle: 150,
  perObjective: 250,
  perRevive: 200,
  escapeBonus: 1500,
  noDetectBonus: 1200
};

export const PUZZLE_CONFIG = {
  terminal: { baseLength: 3, maxLength: 5, symbols: '0123456789ABCDEF', timeLimit: 50 },
  power: { baseNodes: 3, maxNodes: 5, timeLimit: 65 },
  circuit: { baseSize: 3, maxSize: 4, timeLimit: 95 },
  hackTimePerTier: [2.2, 3.2, 4.5, 6.0]
};

export const MAPGEN = {
  levels: [
    { id: 1, name: 'RESEARCH LAB',  w: 64, h: 48, minRoom: 9,  maxDepth: 4, enemies: 4,  types: ['GUARDIAN'], lockedDoors: 2, terminals: 1, generators: 0, loot: 11, dataChips: 5 },
    { id: 2, name: 'SERVER ROOM',   w: 72, h: 52, minRoom: 8,  maxDepth: 5, enemies: 6,  types: ['GUARDIAN', 'HUNTER'], lockedDoors: 3, terminals: 3, generators: 0, loot: 13, dataChips: 7 },
    { id: 3, name: 'SECURITY ZONE', w: 80, h: 56, minRoom: 8,  maxDepth: 5, enemies: 8,  types: ['GUARDIAN', 'HUNTER', 'SENTINEL'], lockedDoors: 3, terminals: 3, generators: 2, loot: 14, dataChips: 9 },
    { id: 4, name: 'ROBOT FACTORY', w: 88, h: 60, minRoom: 9,  maxDepth: 6, enemies: 10, types: ['HUNTER', 'SENTINEL', 'NEXUS_AGENT'], lockedDoors: 3, terminals: 4, generators: 2, loot: 15, dataChips: 11 },
    { id: 5, name: 'AI CORE',       w: 84, h: 60, minRoom: 10, maxDepth: 5, enemies: 8,  types: ['SENTINEL', 'NEXUS_AGENT'], lockedDoors: 2, terminals: 4, generators: 3, loot: 16, dataChips: 12, boss: true }
  ],
  training: { id: 0, name: 'TRAINING SIM', w: 44, h: 34, minRoom: 9, maxDepth: 3, enemies: 2, types: ['GUARDIAN'], lockedDoors: 1, terminals: 1, generators: 1, loot: 6, dataChips: 3 },
  coop:  { id: 90, name: 'CO-OP FACILITY', w: 84, h: 60, minRoom: 9, maxDepth: 5, enemies: 10, types: ['GUARDIAN', 'HUNTER', 'SENTINEL'], lockedDoors: 4, terminals: 4, generators: 2, loot: 16, dataChips: 10 },
  pvp:   { id: 91, name: 'ESCAPE RACE', w: 90, h: 64, minRoom: 9, maxDepth: 5, enemies: 7, types: ['GUARDIAN', 'HUNTER'], lockedDoors: 3, terminals: 4, generators: 2, loot: 24, dataChips: 14 },
  daily: { id: 92, name: 'DAILY CHALLENGE', w: 76, h: 56, minRoom: 9, maxDepth: 5, enemies: 9, types: ['GUARDIAN', 'HUNTER', 'SENTINEL'], lockedDoors: 4, terminals: 3, generators: 2, loot: 10, dataChips: 10 }
};

export const BOSS = {
  phases: 5,
  phaseHealth: [1.0, 0.8, 0.6, 0.4, 0.2],
  guardianWave: [2, 3, 4, 5, 6],
  collapseDuration: 75,
  coreHacksRequired: 3,
  reactorsRequired: 2
};

export const TIMERS = {
  pvpMatchLimit: 600,
  coopMatchLimit: 1200,
  aiHunterLimit: 780,
  dailyLimit: 780,
  lobbyCountdown: 5
};

export const PVP = {
  sabotageCost: 1,           // energy cells
  lockDoorDuration: 16,
  revealDuration: 8,
  trapDamage: 30,
  stealRange: 60,
  escapeKeyFragments: 3
};
