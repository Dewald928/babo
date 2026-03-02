// ─────────────────────────────────────────────────────────────────────────────
// IMPORTS
// ─────────────────────────────────────────────────────────────────────────────
import {
  type ReducerCtx,
  schema,
  t,
  table,
  SenderError,
} from 'spacetimedb/server';
import { Identity, ScheduleAt, Timestamp } from 'spacetimedb';

// ─────────────────────────────────────────────────────────────────────────────
// CHAT TABLES (existing)
// ─────────────────────────────────────────────────────────────────────────────
const user = table(
  { name: 'user', public: true },
  {
    identity: t.identity().primaryKey(),
    name: t.string().optional(),
    online: t.bool(),
  }
);

const message = table(
  { name: 'message', public: true },
  { sender: t.identity(), sent: t.timestamp(), text: t.string() }
);

// ─────────────────────────────────────────────────────────────────────────────
// GAME TABLES
// ─────────────────────────────────────────────────────────────────────────────
const spawnPoint = table(
  { name: 'spawn_point', public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    x: t.f32(),
    y: t.f32(),
  }
);

const wall = table(
  { name: 'wall', public: true },
  {
    id: t.u64().primaryKey().autoInc(),
    x: t.f32(),
    y: t.f32(),
    width: t.f32(),
    height: t.f32(),
  }
);

const WEAPON_TYPES = ['shotgun', 'machine_gun', 'sniper'] as const;
type WeaponType = (typeof WEAPON_TYPES)[number];

const player = table(
  { name: 'player', public: true },
  {
    identity: t.identity().primaryKey(),
    x: t.f32(),
    y: t.f32(),
    rotation: t.f32(),
    hp: t.i32(),
    alive: t.bool(),
    invulnUntil: t.timestamp().optional(),
    name: t.string().optional(),
    weaponType: t.string(),
    lastShotAt: t.timestamp().optional(),
    kills: t.i32(),
    deaths: t.i32(),
    ready: t.bool(),
    fillColor: t.i32(),
    strokeColor: t.i32(),
    strokeWidth: t.f32(),
    accentLineCount: t.i32(),
  }
);

const gameState = table(
  { name: 'game_state', public: true },
  {
    id: t.u64().primaryKey(),
    phase: t.string(),
    roundNumber: t.u64(),
    roundEndsAt: t.timestamp().optional(),
    scoreboardEndsAt: t.timestamp().optional(),
  }
);

// Type helpers for identity index access (SchemaDef inference treats identity as RangedIndex; at runtime it has .find/.update)
type PlayerRow = {
  identity: Identity;
  x: number;
  y: number;
  rotation: number;
  hp: number;
  alive: boolean;
  invulnUntil?: Timestamp;
  name?: string;
  weaponType: string;
  lastShotAt?: Timestamp;
  kills: number;
  deaths: number;
  ready: boolean;
  fillColor: number;
  strokeColor: number;
  strokeWidth: number;
  accentLineCount: number;
};
type PlayerIdentityIndex = { find(id: Identity): PlayerRow | undefined; update(row: PlayerRow): void; delete(id: Identity): void };
type UserRow = { identity: Identity; name?: string; online: boolean };
type UserIdentityIndex = { find(id: Identity): UserRow | undefined; update(row: UserRow): void };

// RespawnJob: scheduled table; run_respawn defined after schema so closure () => run_respawn resolves at job runtime.
// Explicit return type breaks circular type inference (respawnJob → run_respawn → spacetimedb → respawnJob).
const respawnJob = table(
  {
    name: 'respawn_job',
    scheduled: (): any => run_respawn,
  },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
    identity: t.identity(),
  }
);

const roundEndJob = table(
  {
    name: 'round_end_job',
    scheduled: (): any => run_round_end,
  },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
  }
);

const lobbyTransitionJob = table(
  {
    name: 'lobby_transition_job',
    scheduled: (): any => run_back_to_lobby,
  },
  {
    scheduledId: t.u64().primaryKey().autoInc(),
    scheduledAt: t.scheduleAt(),
  }
);

const spacetimedb = schema({
  user,
  message,
  spawnPoint,
  wall,
  player,
  gameState,
  respawnJob,
  roundEndJob,
  lobbyTransitionJob,
});
export default spacetimedb;

// Scheduled reducer: respawn player at random spawn with invuln (row passed as arg)
type RespawnJobArg = { scheduledId: bigint; scheduledAt: import('spacetimedb').ScheduleAt; identity: Identity };
export const run_respawn = spacetimedb.reducer(
  { arg: respawnJob.rowType },
  (ctx, { arg }: { arg: RespawnJobArg }) => {
  const spawns = [...ctx.db.spawnPoint.iter()];
  if (spawns.length === 0) return;
  const spawn = spawns[ctx.random.integerInRange(0, spawns.length - 1)];
  const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const p = playerById.find(arg.identity);
    if (!p) return;
    const invulnEnd = new Timestamp(ctx.timestamp.microsSinceUnixEpoch + INVULN_DURATION_MICROS);
    playerById.update({
      ...p,
      x: Number(spawn.x),
      y: Number(spawn.y),
      rotation: 0,
      hp: 100,
      alive: true,
      invulnUntil: invulnEnd,
    });
  }
);

type RoundEndJobArg = { scheduledId: bigint; scheduledAt: import('spacetimedb').ScheduleAt };
export const run_round_end = spacetimedb.reducer(
  { arg: roundEndJob.rowType },
  (ctx: ReducerCtx<any>, _args: { arg: RoundEndJobArg }) => {
    const gs = ctx.db.gameState.id.find(1n);
    if (!gs) return;
    const now = ctx.timestamp.microsSinceUnixEpoch;
    const scoreboardEndsAt = now + SCOREBOARD_DURATION_MICROS;
    ctx.db.gameState.id.update({
      ...gs,
      phase: 'round_end',
      roundEndsAt: undefined,
      scoreboardEndsAt: new Timestamp(scoreboardEndsAt),
    });
    ctx.db.lobbyTransitionJob.insert({
      scheduledId: 0n,
      scheduledAt: ScheduleAt.time(scoreboardEndsAt),
    });
  }
);

type LobbyTransitionJobArg = { scheduledId: bigint; scheduledAt: import('spacetimedb').ScheduleAt };
export const run_back_to_lobby = spacetimedb.reducer(
  { arg: lobbyTransitionJob.rowType },
  (ctx: ReducerCtx<any>, _args: { arg: LobbyTransitionJobArg }) => {
    const gs = ctx.db.gameState.id.find(1n);
    if (!gs) return;
    ctx.db.gameState.id.update({
      ...gs,
      phase: 'lobby',
      roundEndsAt: undefined,
      scoreboardEndsAt: undefined,
    });
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    for (const p of ctx.db.player.iter()) {
      playerById.update({ ...p, ready: false });
    }
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// GAME CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────
const MAP_WIDTH = 1000;
const MAP_HEIGHT = 1000;
const PLAYER_RADIUS = 20;
const WALL_PADDING = 80;
const RESPAWN_DELAY_MICROS = 3_000_000n; // 3 seconds
const INVULN_DURATION_MICROS = 1_000_000n; // 1 second
const ROUND_DURATION_MICROS = 180_000_000n; // 3 minutes
const SCOREBOARD_DURATION_MICROS = 10_000_000n; // 10 seconds

// Weapon constants
const SHOTGUN_PELLETS = 7;
const SHOTGUN_SPREAD_RAD = 0.5236; // ~30 degrees
const SHOTGUN_DAMAGE_PER_PELLET = 10;
const SHOTGUN_COOLDOWN_MICROS = 700_000n; // 700 ms
const MACHINE_GUN_DAMAGE = 14;
const MACHINE_GUN_COOLDOWN_MICROS = 100_000n; // 100 ms
const SNIPER_DAMAGE = 90;
const SNIPER_COOLDOWN_MICROS = 2_000_000n; // 2 seconds

// Max raycast range per weapon (world units; hits beyond this don't count).
// Must match client src/weaponRanges.ts so bullet visuals travel the same distance.
const SHOTGUN_MAX_RANGE = 200;
const MACHINE_GUN_MAX_RANGE = 400;
const SNIPER_MAX_RANGE = 1000;

// ─────────────────────────────────────────────────────────────────────────────
// RAYCAST HELPERS (line-rect and line-circle)
// ─────────────────────────────────────────────────────────────────────────────
function lineRectIntersect(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  rx: number,
  ry: number,
  w: number,
  h: number
): number | null {
  let tMin = 0;
  let tMax = Infinity;
  if (Math.abs(dx) > 1e-9) {
    const t1 = (rx - ox) / dx;
    const t2 = (rx + w - ox) / dx;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  } else if (ox < rx || ox > rx + w) return null;
  if (Math.abs(dy) > 1e-9) {
    const t1 = (ry - oy) / dy;
    const t2 = (ry + h - oy) / dy;
    tMin = Math.max(tMin, Math.min(t1, t2));
    tMax = Math.min(tMax, Math.max(t1, t2));
  } else if (oy < ry || oy > ry + h) return null;
  if (tMin <= tMax && tMin >= 0) return tMin;
  return null;
}

function lineCircleIntersect(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  cx: number,
  cy: number,
  r: number
): number | null {
  const px = ox - cx;
  const py = oy - cy;
  const a = dx * dx + dy * dy;
  const b = 2 * (px * dx + py * dy);
  const c = px * px + py * py - r * r;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const sqrt = Math.sqrt(disc);
  const t1 = (-b - sqrt) / (2 * a);
  const t2 = (-b + sqrt) / (2 * a);
  if (t1 >= 0) return t1;
  if (t2 >= 0) return t2;
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// CHAT REDUCERS (existing)
// ─────────────────────────────────────────────────────────────────────────────
function validateName(name: string) {
  if (!name) throw new SenderError('Names must not be empty');
}

export const set_name = spacetimedb.reducer(
  { name: t.string() },
  (ctx, { name }: { name: string }) => {
    validateName(name);
    const userById = ctx.db.user.identity as unknown as UserIdentityIndex;
    const u = userById.find(ctx.sender);
    if (!u) throw new SenderError('Cannot set name for unknown user');
    userById.update({ ...u, name });
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const pl = playerById.find(ctx.sender);
    if (pl) playerById.update({ ...pl, name });
  }
);

function validateMessage(text: string) {
  if (!text) throw new SenderError('Messages must not be empty');
}

export const send_message = spacetimedb.reducer(
  { text: t.string() },
  (ctx, { text }: { text: string }) => {
    validateMessage(text);
    ctx.db.message.insert({
      sender: ctx.sender,
      text,
      sent: ctx.timestamp,
    });
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// INIT: spawn points and walls
// ─────────────────────────────────────────────────────────────────────────────
export const init = spacetimedb.init((ctx) => {
  const s = ctx.db.spawnPoint;
  s.insert({ id: 0n, x: WALL_PADDING, y: WALL_PADDING });
  s.insert({ id: 0n, x: MAP_WIDTH - WALL_PADDING, y: WALL_PADDING });
  s.insert({ id: 0n, x: MAP_WIDTH - WALL_PADDING, y: MAP_HEIGHT - WALL_PADDING });
  s.insert({ id: 0n, x: WALL_PADDING, y: MAP_HEIGHT - WALL_PADDING });

  const w = ctx.db.wall;
  const wallThick = 40;
  const gap = 200;
  w.insert({ id: 0n, x: 0, y: 0, width: MAP_WIDTH, height: wallThick });
  w.insert({ id: 0n, x: 0, y: MAP_HEIGHT - wallThick, width: MAP_WIDTH, height: wallThick });
  w.insert({ id: 0n, x: 0, y: 0, width: wallThick, height: MAP_HEIGHT });
  w.insert({ id: 0n, x: MAP_WIDTH - wallThick, y: 0, width: wallThick, height: MAP_HEIGHT });
  w.insert({ id: 0n, x: MAP_WIDTH / 2 - gap / 2, y: MAP_HEIGHT / 2 - wallThick / 2, width: gap, height: wallThick });
  w.insert({ id: 0n, x: MAP_WIDTH / 2 - wallThick / 2, y: MAP_HEIGHT / 2 - gap / 2, width: wallThick, height: gap });

  ctx.db.gameState.insert({
    id: 1n,
    phase: 'lobby',
    roundNumber: 0n,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CONNECT: create User + Player at random spawn
// ─────────────────────────────────────────────────────────────────────────────
export const onConnect = spacetimedb.clientConnected((ctx) => {
  const userById = ctx.db.user.identity as unknown as UserIdentityIndex;
  const u = userById.find(ctx.sender);
  if (u) {
    userById.update({ ...u, online: true });
  } else {
    ctx.db.user.insert({
      name: undefined,
      identity: ctx.sender,
      online: true,
    });
  }

  const spawns = [...ctx.db.spawnPoint.iter()];
  if (spawns.length === 0) return;
  const spawn = spawns[ctx.random.integerInRange(0, spawns.length - 1)];
  const invulnEnd = new Timestamp(ctx.timestamp.microsSinceUnixEpoch + INVULN_DURATION_MICROS);
  const existingUser = userById.find(ctx.sender);
  ctx.db.player.insert({
    identity: ctx.sender,
    x: spawn.x,
    y: spawn.y,
    rotation: 0,
    hp: 100,
    alive: true,
    invulnUntil: invulnEnd,
    name: existingUser?.name,
    weaponType: 'machine_gun',
    kills: 0,
    deaths: 0,
    ready: false,
    fillColor: 0x38b2ac,
    strokeColor: 0x2c7a7b,
    strokeWidth: 2,
    accentLineCount: 0,
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DISCONNECT: mark user offline, remove player
// ─────────────────────────────────────────────────────────────────────────────
export const onDisconnect = spacetimedb.clientDisconnected((ctx) => {
  const userById = ctx.db.user.identity as unknown as UserIdentityIndex;
  const u = userById.find(ctx.sender);
  if (u) userById.update({ ...u, online: false });
  const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
  playerById.delete(ctx.sender);
});

// ─────────────────────────────────────────────────────────────────────────────
// move_input: server-authoritative movement with wall collision
// ─────────────────────────────────────────────────────────────────────────────
export const move_input = spacetimedb.reducer(
  { vx: t.f32(), vy: t.f32(), rotation: t.f32() },
  (ctx, { vx, vy, rotation }: { vx: number; vy: number; rotation: number }) => {
    const gs = ctx.db.gameState.id.find(1n);
    if (!gs || gs.phase !== 'playing') return;
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const p = playerById.find(ctx.sender);
    if (!p || !p.alive) return;

    let nx = p.x + vx;
    let ny = p.y + vy;

    nx = Math.max(PLAYER_RADIUS, Math.min(MAP_WIDTH - PLAYER_RADIUS, nx));
    ny = Math.max(PLAYER_RADIUS, Math.min(MAP_HEIGHT - PLAYER_RADIUS, ny));

    for (const wallRow of ctx.db.wall.iter()) {
      const wx = wallRow.x;
      const wy = wallRow.y;
      const ww = wallRow.width;
      const wh = wallRow.height;
      const pad = PLAYER_RADIUS;
      if (nx + pad > wx && nx - pad < wx + ww && ny + pad > wy && ny - pad < wy + wh) {
        if (p.x <= wx && nx > wx) nx = wx - pad;
        if (p.x >= wx + ww && nx < wx + ww) nx = wx + ww + pad;
        if (p.y <= wy && ny > wy) ny = wy - pad;
        if (p.y >= wy + wh && ny < wy + wh) ny = wy + wh + pad;
      }
    }

    playerById.update({
      ...p,
      x: nx,
      y: ny,
      rotation,
    });
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// set_style: update player appearance (fill, stroke, accent lines)
// ─────────────────────────────────────────────────────────────────────────────
const MAX_COLOR = 0xffffff;
const MAX_STROKE_WIDTH = 10;
const MAX_ACCENT_LINES = 8;

export const set_style = spacetimedb.reducer(
  {
    fillColor: t.i32().optional(),
    strokeColor: t.i32().optional(),
    strokeWidth: t.f32().optional(),
    accentLineCount: t.i32().optional(),
  },
  (
    ctx,
    args: {
      fillColor?: number;
      strokeColor?: number;
      strokeWidth?: number;
      accentLineCount?: number;
    },
  ) => {
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const p = playerById.find(ctx.sender);
    if (!p) throw new SenderError('No player');

    let fillColor = p.fillColor;
    let strokeColor = p.strokeColor;
    let strokeWidth = p.strokeWidth;
    let accentLineCount = p.accentLineCount;

    if (args.fillColor !== undefined) {
      if (args.fillColor < 0 || args.fillColor > MAX_COLOR) throw new SenderError('Invalid fillColor');
      fillColor = args.fillColor;
    }
    if (args.strokeColor !== undefined) {
      if (args.strokeColor < 0 || args.strokeColor > MAX_COLOR) throw new SenderError('Invalid strokeColor');
      strokeColor = args.strokeColor;
    }
    if (args.strokeWidth !== undefined) {
      if (args.strokeWidth < 0 || args.strokeWidth > MAX_STROKE_WIDTH) throw new SenderError('Invalid strokeWidth');
      strokeWidth = args.strokeWidth;
    }
    if (args.accentLineCount !== undefined) {
      if (args.accentLineCount < 0 || args.accentLineCount > MAX_ACCENT_LINES) throw new SenderError('Invalid accentLineCount');
      accentLineCount = args.accentLineCount;
    }

    playerById.update({
      ...p,
      fillColor,
      strokeColor,
      strokeWidth,
      accentLineCount,
    });
  },
);

// ─────────────────────────────────────────────────────────────────────────────
// set_ready: toggle ready in lobby
// ─────────────────────────────────────────────────────────────────────────────
export const set_ready = spacetimedb.reducer(
  { ready: t.bool() },
  (ctx, { ready }: { ready: boolean }) => {
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const p = playerById.find(ctx.sender);
    if (!p) throw new SenderError('No player');
    playerById.update({ ...p, ready });
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// start_round: move from lobby to playing, reset players, schedule round end
// ─────────────────────────────────────────────────────────────────────────────
export const start_round = spacetimedb.reducer((ctx) => {
  let gs = ctx.db.gameState.id.find(1n);
  if (!gs) {
    ctx.db.gameState.insert({ id: 1n, phase: 'lobby', roundNumber: 0n });
    gs = ctx.db.gameState.id.find(1n)!;
  }
  if (gs.phase !== 'lobby') throw new SenderError('Round already started or in progress');
  const now = ctx.timestamp.microsSinceUnixEpoch;
  const roundEndsAt = now + ROUND_DURATION_MICROS;
  ctx.db.gameState.id.update({
    ...gs,
    phase: 'playing',
    roundNumber: gs.roundNumber + 1n,
    roundEndsAt: new Timestamp(roundEndsAt),
  });
  const spawns = [...ctx.db.spawnPoint.iter()];
  if (spawns.length === 0) return;
  const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
  for (const p of ctx.db.player.iter()) {
    const spawn = spawns[ctx.random.integerInRange(0, spawns.length - 1)];
    const invulnEnd = new Timestamp(now + INVULN_DURATION_MICROS);
    playerById.update({
      ...p,
      x: spawn.x,
      y: spawn.y,
      rotation: 0,
      hp: 100,
      alive: true,
      invulnUntil: invulnEnd,
      kills: 0,
      deaths: 0,
    });
  }
  ctx.db.roundEndJob.insert({ scheduledId: 0n, scheduledAt: ScheduleAt.time(roundEndsAt) });
});

// ─────────────────────────────────────────────────────────────────────────────
// select_weapon: choose weapon when dead (before respawn)
// ─────────────────────────────────────────────────────────────────────────────
export const select_weapon = spacetimedb.reducer(
  { weaponType: t.string() },
  (ctx, { weaponType }: { weaponType: string }) => {
    if (!WEAPON_TYPES.includes(weaponType as WeaponType)) {
      throw new SenderError('Invalid weapon type');
    }
    const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
    const p = playerById.find(ctx.sender);
    if (!p) throw new SenderError('No player');
    if (p.alive) throw new SenderError('Cannot change weapon while alive');
    playerById.update({ ...p, weaponType });
  }
);

// ─────────────────────────────────────────────────────────────────────────────
// shoot: hitscan per weapon type (shotgun spread, MG fast, sniper high damage)
// ─────────────────────────────────────────────────────────────────────────────
function getWeaponCooldownMicros(weaponType: string): bigint {
  switch (weaponType) {
    case 'shotgun':
      return SHOTGUN_COOLDOWN_MICROS;
    case 'machine_gun':
      return MACHINE_GUN_COOLDOWN_MICROS;
    case 'sniper':
      return SNIPER_COOLDOWN_MICROS;
    default:
      return MACHINE_GUN_COOLDOWN_MICROS;
  }
}

function getWeaponMaxRange(weaponType: string): number {
  switch (weaponType) {
    case 'shotgun':
      return SHOTGUN_MAX_RANGE;
    case 'machine_gun':
      return MACHINE_GUN_MAX_RANGE;
    case 'sniper':
      return SNIPER_MAX_RANGE;
    default:
      return MACHINE_GUN_MAX_RANGE;
  }
}

function raycastHit(
  ctx: ReducerCtx<any>,
  sender: Identity,
  timestamp: Timestamp,
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxRange?: number
): Identity | null {
  let bestT: number | null = null;
  let hitIdentity: Identity | null = null;

  for (const wallRow of ctx.db.wall.iter()) {
    const t = lineRectIntersect(ox, oy, dx, dy, wallRow.x, wallRow.y, wallRow.width, wallRow.height);
    if (t !== null && (bestT === null || t < bestT)) bestT = t;
  }

  for (const other of ctx.db.player.iter()) {
    if (other.identity.isEqual(sender)) continue;
    if (!other.alive) continue;
    const inv = other.invulnUntil;
    if (inv && inv.microsSinceUnixEpoch > timestamp.microsSinceUnixEpoch) continue;
    const t = lineCircleIntersect(ox, oy, dx, dy, other.x, other.y, PLAYER_RADIUS);
    if (t !== null && t > 0 && (bestT === null || t < bestT)) {
      bestT = t;
      hitIdentity = other.identity;
    }
  }

  if (maxRange != null && bestT != null && bestT > maxRange) return null;
  return hitIdentity;
}

export const shoot = spacetimedb.reducer((ctx) => {
  const gs = ctx.db.gameState.id.find(1n);
  if (!gs || gs.phase !== 'playing') return;
  const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
  const shooter = playerById.find(ctx.sender);
  if (!shooter || !shooter.alive) return;
  const invuln = shooter.invulnUntil;
  if (invuln && invuln.microsSinceUnixEpoch > ctx.timestamp.microsSinceUnixEpoch) return;

  const weaponType = shooter.weaponType || 'machine_gun';
  const cooldownMicros = getWeaponCooldownMicros(weaponType);
  const now = ctx.timestamp.microsSinceUnixEpoch;
  if (shooter.lastShotAt && now - shooter.lastShotAt.microsSinceUnixEpoch < cooldownMicros) return;

  const ox = shooter.x;
  const oy = shooter.y;
  const baseAngle = shooter.rotation;

  const maxRange = getWeaponMaxRange(weaponType);
  const damageMap = new Map<string, number>();

  if (weaponType === 'shotgun') {
    for (let i = 0; i < SHOTGUN_PELLETS; i++) {
      const spread = (ctx.random() - 0.5) * 2 * SHOTGUN_SPREAD_RAD;
      const angle = baseAngle + spread;
      const dx = Math.cos(angle);
      const dy = Math.sin(angle);
      const hit = raycastHit(ctx, ctx.sender, ctx.timestamp, ox, oy, dx, dy, maxRange);
      if (hit) {
        const key = hit.toHexString();
        damageMap.set(key, (damageMap.get(key) || 0) + SHOTGUN_DAMAGE_PER_PELLET);
      }
    }
  } else {
    const dx = Math.cos(baseAngle);
    const dy = Math.sin(baseAngle);
    const hit = raycastHit(ctx, ctx.sender, ctx.timestamp, ox, oy, dx, dy, maxRange);
    if (hit) {
      const dmg = weaponType === 'sniper' ? SNIPER_DAMAGE : MACHINE_GUN_DAMAGE;
      damageMap.set(hit.toHexString(), dmg);
    }
  }

  let deathCount = 0;
  for (const [identityHex, dmg] of damageMap) {
    const targetIdentity = ctx.db.player.iter().find((p) => p.identity.toHexString() === identityHex)?.identity;
    if (!targetIdentity) continue;
    const target = playerById.find(targetIdentity);
    if (!target || !target.alive) continue;
    const newHp = Math.max(0, target.hp - dmg);
    const alive = newHp > 0;

    if (alive) {
      playerById.update({ ...target, hp: newHp });
    } else {
      playerById.update({ ...target, hp: 0, alive: false, deaths: target.deaths + 1 });
      const at = ctx.timestamp.microsSinceUnixEpoch + RESPAWN_DELAY_MICROS;
      ctx.db.respawnJob.insert({
        scheduledId: 0n,
        scheduledAt: ScheduleAt.time(at),
        identity: targetIdentity,
      });
      deathCount += 1;
    }
  }

  const shooterFinal = playerById.find(ctx.sender);
  if (shooterFinal) {
    playerById.update({
      ...shooterFinal,
      lastShotAt: ctx.timestamp,
      kills: shooterFinal.kills + deathCount,
    });
  }
});
