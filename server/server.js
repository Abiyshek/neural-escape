/**
 * server/server.js
 * Express + Socket.IO entry point.
 *
 * Serves the client, exposes the shared simulation modules at /shared so the
 * browser imports the exact same files the server runs, and hosts the
 * authoritative multiplayer.
 */

import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { Server as SocketServer } from 'socket.io';

import { dailyKey, dailySeed } from '../shared/rng.js';
import { MAPGEN } from '../shared/gameConfig.js';
import { Leaderboard } from './game/leaderboard.js';
import { RoomManager } from './rooms/roomManager.js';
import { registerSocketHandlers } from './networking/socketHandlers.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const app = express();
const httpServer = createServer(app);
const io = new SocketServer(httpServer, {
  cors: { origin: process.env.CORS_ORIGIN || '*', methods: ['GET', 'POST'] },
  pingInterval: 10_000,
  pingTimeout: 12_000,
  maxHttpBufferSize: 1e5
});

const rooms = new RoomManager();
const leaderboard = new Leaderboard();

/* ------------------------------------------------------------------ *
 * Static assets
 * ------------------------------------------------------------------ */

app.disable('x-powered-by');
app.use(express.json({ limit: '32kb' }));

// The client imports ../../shared/* which resolves to /shared/* in the browser.
app.use('/shared', express.static(join(ROOT, 'shared'), {
  maxAge: '5m',
  setHeaders: (res) => res.setHeader('Content-Type', 'text/javascript; charset=utf-8')
}));
app.use(express.static(join(ROOT, 'client'), { maxAge: '5m', extensions: ['html'] }));

/* ------------------------------------------------------------------ *
 * HTTP API
 * ------------------------------------------------------------------ */

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    uptime: Math.round(process.uptime()),
    ...rooms.stats,
    node: process.version
  });
});

app.get('/api/daily', (req, res) => {
  res.json({
    date: dailyKey(),
    seed: dailySeed(),
    map: { name: MAPGEN.daily.name, width: MAPGEN.daily.w, height: MAPGEN.daily.h },
    rows: leaderboard.daily()
  });
});

app.get('/api/leaderboard/:board?', (req, res) => {
  const board = (req.params.board || 'OVERALL').toUpperCase();
  const limit = Math.min(Number(req.query.limit) || 25, 50);
  res.json({ board, rows: leaderboard.get(board, limit) });
});

app.get('/api/rooms', (req, res) => {
  res.json({ rooms: rooms.listPublic() });
});

// Single-page fallback so a refresh on any path still loads the game.
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.includes('.')) return next();
  res.sendFile(join(ROOT, 'client', 'index.html'));
});

app.use((err, req, res, next) => {
  console.error('[http] error:', err);
  res.status(500).json({ error: 'Facility uplink failure.' });
});

/* ------------------------------------------------------------------ *
 * Sockets
 * ------------------------------------------------------------------ */

const teardownSockets = registerSocketHandlers(io, { rooms, leaderboard });

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */

async function start() {
  await leaderboard.load();

  // A port collision is the single most common way this fails to start, and the
  // default stack trace explains nothing. Say what happened and what to do.
  httpServer.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`\n  Port ${PORT} is already in use.`);
      console.error('  Another Neural Escape server is probably still running.\n');
      console.error('  Free it, or pick another port:');
      console.error(`    Windows:  netstat -ano | findstr :${PORT}   then  taskkill /PID <pid> /F`);
      console.error(`    macOS/Linux:  lsof -ti:${PORT} | xargs kill`);
      console.error(`    Or just:  PORT=3001 npm start\n`);
    } else {
      console.error('[server] listen failed:', err);
    }
    process.exit(1);
  });

  httpServer.listen(PORT, HOST, () => {
    const shown = HOST === '0.0.0.0' ? 'localhost' : HOST;
    console.log('');
    console.log('  NEURAL ESCAPE');
    console.log('  ─────────────────────────────────────────');
    console.log(`  Server:  http://${shown}:${PORT}`);
    console.log(`  Daily:   ${dailyKey()}  (seed ${dailySeed()})`);
    console.log(`  Node:    ${process.version}`);
    console.log('  ─────────────────────────────────────────');
    console.log('');
  });
}

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[server] ${signal} received, shutting down...`);

  teardownSockets();
  // Stop every running match so no interval keeps the process alive.
  for (const room of rooms.rooms.values()) {
    if (room.match) room.match.stop();
  }
  io.close();
  await leaderboard.flush();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (err) => console.error('[server] unhandled rejection:', err));

// An uncaught exception leaves the process in an unknown state. Logging it and
// carrying on means a half-dead server that still holds the port - which is
// worse than crashing. Report it, then exit so a supervisor can restart cleanly.
process.on('uncaughtException', (err) => {
  console.error('[server] uncaught exception:', err);
  process.exit(1);
});

start().catch((err) => {
  console.error('[server] failed to start:', err);
  process.exit(1);
});
