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

const spacetimedb = schema({
  user,
  message,
  spawnPoint,
  wall,
  player,
  respawnJob,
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

// ─────────────────────────────────────────────────────────────────────────────
// GAME CONSTANTS
// ─────────────────────────────────────────────────────────────────────────────
const MAP_WIDTH = 1000;
const MAP_HEIGHT = 1000;
const PLAYER_RADIUS = 20;
const WALL_PADDING = 80;
const HITSCAN_DAMAGE = 25;
const RESPAWN_DELAY_MICROS = 3_000_000n; // 3 seconds
const INVULN_DURATION_MICROS = 1_000_000n; // 1 second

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
  ctx.db.player.insert({
    identity: ctx.sender,
    x: spawn.x,
    y: spawn.y,
    rotation: 0,
    hp: 100,
    alive: true,
    invulnUntil: invulnEnd,
    name: undefined,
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
// shoot: hitscan raycast, damage first hit player (excluding self and invuln)
// ─────────────────────────────────────────────────────────────────────────────
export const shoot = spacetimedb.reducer((ctx) => {
  const playerById = ctx.db.player.identity as unknown as PlayerIdentityIndex;
  const shooter = playerById.find(ctx.sender);
  if (!shooter || !shooter.alive) return;
  const invuln = shooter.invulnUntil;
  if (invuln && invuln.microsSinceUnixEpoch > ctx.timestamp.microsSinceUnixEpoch) return;

  const dx = Math.cos(shooter.rotation);
  const dy = Math.sin(shooter.rotation);
  const ox = shooter.x;
  const oy = shooter.y;

  let bestT: number | null = null;
  let hitIdentity: Identity | null = null;

  for (const wallRow of ctx.db.wall.iter()) {
    const t = lineRectIntersect(ox, oy, dx, dy, wallRow.x, wallRow.y, wallRow.width, wallRow.height);
    if (t !== null && (bestT === null || t < bestT)) bestT = t;
  }

  for (const other of ctx.db.player.iter()) {
    if (other.identity.isEqual(ctx.sender)) continue;
    if (!other.alive) continue;
    const inv = other.invulnUntil;
    if (inv && inv.microsSinceUnixEpoch > ctx.timestamp.microsSinceUnixEpoch) continue;
    const t = lineCircleIntersect(ox, oy, dx, dy, other.x, other.y, PLAYER_RADIUS);
    if (t !== null && t > 0 && (bestT === null || t < bestT)) {
      bestT = t;
      hitIdentity = other.identity;
    }
  }

  if (hitIdentity === null) return;

  const target = playerById.find(hitIdentity);
  if (!target) return;
  const newHp = Math.max(0, target.hp - HITSCAN_DAMAGE);
  const alive = newHp > 0;

  if (alive) {
    playerById.update({ ...target, hp: newHp });
  } else {
    playerById.update({ ...target, hp: 0, alive: false });
    const at = ctx.timestamp.microsSinceUnixEpoch + RESPAWN_DELAY_MICROS;
    ctx.db.respawnJob.insert({
      scheduledId: 0n,
      scheduledAt: ScheduleAt.time(at),
      identity: hitIdentity,
    });
  }
});
