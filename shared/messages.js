/**
 * shared/messages.js
 * The complete network protocol vocabulary plus NEXUS dialogue.
 * Both sides import these constants so a typo becomes an import error rather
 * than a silently dropped packet.
 */

/** Client -> Server */
export const C2S = {
  HANDSHAKE: 'c:handshake',
  CREATE_ROOM: 'c:room:create',
  JOIN_ROOM: 'c:room:join',
  LEAVE_ROOM: 'c:room:leave',
  SET_READY: 'c:room:ready',
  SET_CLASS: 'c:room:class',
  START_GAME: 'c:room:start',
  LIST_ROOMS: 'c:room:list',
  INPUT: 'c:input',
  INTERACT: 'c:interact',
  ABILITY: 'c:ability',
  USE_ITEM: 'c:item:use',
  ATTACK: 'c:attack',
  REVIVE: 'c:revive',
  PUZZLE_SUBMIT: 'c:puzzle:submit',
  SABOTAGE: 'c:sabotage',
  CHAT: 'c:chat',
  PING: 'c:ping',
  SUBMIT_SCORE: 'c:score:submit',
  GET_LEADERBOARD: 'c:leaderboard:get',
  GET_DAILY: 'c:daily:get',
  NEXUS_TAUNT: 'c:nexus:taunt'
};

/** Server -> Client */
export const S2C = {
  WELCOME: 's:welcome',
  ERROR: 's:error',
  ROOM_STATE: 's:room:state',
  ROOM_LIST: 's:room:list',
  ROOM_CLOSED: 's:room:closed',
  PLAYER_JOINED: 's:room:joined',
  PLAYER_LEFT: 's:room:left',
  COUNTDOWN: 's:room:countdown',
  MATCH_START: 's:match:start',
  SNAPSHOT: 's:snapshot',
  EVENT: 's:event',
  MATCH_END: 's:match:end',
  PONG: 's:pong',
  LEADERBOARD: 's:leaderboard',
  DAILY: 's:daily',
  CHAT: 's:chat',
  NEXUS_LINE: 's:nexus:line'
};

/** Payload `type` values carried inside S2C.EVENT. */
export const EVT = {
  DOOR_STATE: 'door',
  ITEM_TAKEN: 'item_taken',
  ITEM_DROPPED: 'item_dropped',
  OBJECTIVE: 'objective',
  PUZZLE_STATE: 'puzzle',
  PLAYER_DOWNED: 'downed',
  PLAYER_REVIVED: 'revived',
  PLAYER_DIED: 'died',
  PLAYER_ESCAPED: 'escaped',
  PLAYER_DAMAGED: 'damaged',
  ENEMY_SPAWN: 'enemy_spawn',
  ENEMY_DIED: 'enemy_died',
  ENEMY_STATE: 'enemy_state',
  ALERT_CHANGE: 'alert',
  FACILITY_EVENT: 'facility',
  ABILITY_USED: 'ability',
  SABOTAGE: 'sabotage',
  BOSS_PHASE: 'boss_phase',
  TOAST: 'toast'
};

/** Human readable failures. Keys are also used as error codes over the wire. */
export const ERRORS = {
  ROOM_NOT_FOUND: 'No facility found with that code.',
  ROOM_FULL: 'That facility is at capacity.',
  ROOM_IN_PROGRESS: 'That match has already started.',
  NOT_IN_ROOM: 'You are not inside a facility.',
  NOT_HOST: 'Only the host can start the match.',
  NOT_ENOUGH_PLAYERS: 'Not enough operatives to begin.',
  NOT_READY: 'All operatives must be ready.',
  INVALID_CODE: 'Room codes are six characters.',
  INVALID_NAME: 'Callsign must be 2-16 characters.',
  DUPLICATE_CONNECTION: 'This operative is already connected elsewhere.',
  RATE_LIMITED: 'Slow down.',
  INVALID_ACTION: 'That action is not valid right now.',
  SERVER_ERROR: 'Facility uplink failure.'
};

/**
 * NEXUS dialogue pools. The director picks by situation tag so the AI feels like
 * it is reacting to the player rather than reciting a script.
 */
export const NEXUS_LINES = {
  intro: [
    'Subject NE-01 is awake. Interesting.',
    'You were not scheduled to regain autonomy today.',
    'Every door in this facility answers to me. Proceed anyway.',
    'I have run this scenario 40,201 times. You lose in most of them.'
  ],
  firstDetection: [
    'There you are.',
    'Optical confirmation. Logging your gait signature.',
    'I see you. I will remember how you move.'
  ],
  lostPlayer: [
    'Hiding is a delay, not a plan.',
    'You left the camera arc. I know the three places that leads.',
    'I am not searching. I am waiting.'
  ],
  repeatedCorridor: [
    'Why do you keep using this corridor?',
    'That route again. Predictable.',
    'I have reinforced the path you prefer.'
  ],
  camping: [
    'You have not moved in some time. Should I send someone?',
    'Stillness reads as fear in my models.',
    'I dispatched a unit to your position. Do not thank me.'
  ],
  sprinting: [
    'Your power cells are draining. I can wait.',
    'Running raises your acoustic profile. Keep going.',
    'Speed is not stealth.'
  ],
  avoidingCombat: [
    'You avoid my units. So I will avoid sending them.',
    'Security density increased along your projected route.',
    'Traps are cheaper than robots. You taught me that.'
  ],
  hacked: [
    'That terminal was not yours to open.',
    'You should not have reached this sector.',
    'Interesting. You are learning faster than projected.'
  ],
  alertRed: [
    'Full response authorised.',
    'The facility is no longer neutral.',
    'I have adjusted security.'
  ],
  blackout: [
    'Lights are a courtesy. Courtesy withdrawn.',
    'Enjoy the dark. My units do not need it.'
  ],
  playerDowned: [
    'Structural integrity failing. As modelled.',
    'One down. The rest are noise.'
  ],
  nearExit: [
    'The extraction lift is monitored. Naturally.',
    'You are close. That is why this is the interesting part.',
    'Do you think I left the exit unguarded?'
  ],
  bossIntro: [
    'No more proxies. I will handle this personally.',
    'You reached my core. Congratulations. It changes nothing.',
    'I am the facility. You are inside me.'
  ],
  bossPhase: [
    'Recalculating.',
    'Your ability suite is now offline.',
    'I predicted that movement 0.4 seconds ago.',
    'The reactor is unstable. I do not require the building.'
  ],
  victory: [
    'You left. I retain the data.',
    'Escape logged. Iteration 40,202 begins.',
    'I learned more than you did.'
  ],
  defeat: [
    'Subject terminated. Returning to archive.',
    'Predictable, in the end.',
    'I will use what you taught me on the next one.'
  ],
  pvpRival: [
    'Two subjects. Only one lift.',
    'They are ahead of you. I thought you should know.',
    'Cooperation is statistically irrational here.'
  ]
};

export function pickLine(pool, rand = Math.random) {
  const lines = NEXUS_LINES[pool];
  if (!lines || lines.length === 0) return '';
  return lines[Math.floor(rand() * lines.length)];
}
