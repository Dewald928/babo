import React, { useEffect, useRef, useCallback } from "react";
import Phaser from "phaser";
import { useSpacetimeDB, useTable, useReducer } from "spacetimedb/react";
import { tables, reducers } from "./module_bindings";
import type { Identity } from "spacetimedb";
import { getWeaponMaxRange } from "./weaponRanges";

const WORLD_WIDTH = 1000;
const WORLD_HEIGHT = 1000;
const VIEW_WIDTH = 800;
const VIEW_HEIGHT = 600;
const PLAYER_RADIUS = 20;
const GUN_LENGTH = 28;
const MOVE_RATE = 8;
const SEND_INTERVAL_MS = 80;
const BULLET_SPEED = 24;
const BULLET_RADIUS = 4;
const SHOTGUN_PELLETS = 7;
const SHOTGUN_SPREAD_RAD = 0.52;
const SNIPER_RADIUS = 6;

// Client-side fire rate (ms) for hold-to-fire throttle; must be >= server cooldowns
const SHOTGUN_COOLDOWN_MS = 700;
const MACHINE_GUN_COOLDOWN_MS = 100;
const SNIPER_COOLDOWN_MS = 2000;

function getIdentityKey(identity: Identity): string {
  return identity.toHexString();
}

function pointInRect(px: number, py: number, rx: number, ry: number, rw: number, rh: number): boolean {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}

function pointInCircle(px: number, py: number, cx: number, cy: number, r: number): boolean {
  const dx = px - cx;
  const dy = py - cy;
  return dx * dx + dy * dy <= r * r;
}

export type WeaponType = "shotgun" | "machine_gun" | "sniper";

export type GameData = {
  players: Array<{
    identity: Identity;
    x: number;
    y: number;
    rotation: number;
    hp: number;
    alive: boolean;
    invulnUntil?: { microsSinceUnixEpoch: bigint };
    name?: string;
    weaponType: string;
    lastShotAt?: { microsSinceUnixEpoch: bigint };
    fillColor?: number;
    strokeColor?: number;
    strokeWidth?: number;
    accentLineCount?: number;
  }>;
  walls: Array<{
    id: bigint;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
  localIdentity: Identity | null;
  moveInput: (args: {
    vx: number;
    vy: number;
    rotation: number;
  }) => Promise<unknown>;
  shoot: (args: Record<string, never>) => Promise<unknown>;
};

interface BulletState {
  circle: Phaser.GameObjects.Arc;
  vx: number;
  vy: number;
  distRemaining: number;
  ownerKey?: string;
}

interface SplatState {
  graphics: Phaser.GameObjects.Graphics;
  createdAt: number;
  attachedPlayerKey?: string;
  offsetX?: number;
  offsetY?: number;
}

const SPLAT_LIFETIME_MS = 2500;
const BULLET_HIT_RADIUS = 6; // use for collision (slightly larger than visual for responsiveness)

class GameScene extends Phaser.Scene {
  declare getData: () => GameData;
  declare players: Map<string, Phaser.GameObjects.Arc>;
  declare guns: Map<string, Phaser.GameObjects.Graphics>;
  declare playerDecor: Map<string, Phaser.GameObjects.Graphics>;
  declare bullets: BulletState[];
  declare splats: SplatState[];
  declare walls: Phaser.GameObjects.Rectangle[];
  declare lastSendTime: number;
  declare isFiring: boolean;
  declare lastClientShotTime: number;
  declare lastLocalHp: number | undefined;
  declare lastShotAtByPlayer: Map<string, bigint>;
  declare keys: {
    w: Phaser.Input.Keyboard.Key;
    a: Phaser.Input.Keyboard.Key;
    s: Phaser.Input.Keyboard.Key;
    d: Phaser.Input.Keyboard.Key;
  };

  constructor() {
    super({ key: "Game" });
  }

  init(data: { getData: () => GameData }) {
    this.getData = data.getData;
    this.players = new Map();
    this.guns = new Map();
    this.playerDecor = new Map();
    this.bullets = [];
    this.splats = [];
    this.walls = [];
    this.lastSendTime = 0;
    this.isFiring = false;
    this.lastClientShotTime = 0;
    this.lastLocalHp = undefined;
    this.lastShotAtByPlayer = new Map();
    this.keys = {
      w: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.W),
      a: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.A),
      s: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.S),
      d: this.input.keyboard!.addKey(Phaser.Input.Keyboard.KeyCodes.D),
    };
  }

  create() {
    this.cameras.main.setBounds(0, 0, WORLD_WIDTH, WORLD_HEIGHT);
    // Show something immediately so the canvas isn’t blank before first data
    const bg = this.add.rectangle(
      WORLD_WIDTH / 2,
      WORLD_HEIGHT / 2,
      WORLD_WIDTH,
      WORLD_HEIGHT,
      0x2d3748,
      1,
    );
    bg.setDepth(-1);

    this.input.on("pointerdown", this.handlePointerDown, this);
    this.input.on("pointerup", this.handlePointerUp, this);
  }

  getWeaponCooldownMs(weaponType: string): number {
    switch (weaponType) {
      case "shotgun":
        return SHOTGUN_COOLDOWN_MS;
      case "sniper":
        return SNIPER_COOLDOWN_MS;
      default:
        return MACHINE_GUN_COOLDOWN_MS;
    }
  }

  handlePointerDown() {
    this.isFiring = true;
    this.tryShoot();
  }

  handlePointerUp() {
    this.isFiring = false;
  }

  tryShoot() {
    const d = this.getData?.();
    if (!d) return;
    const local = d.players.find(
      (p) => d.localIdentity && p.identity.isEqual(d.localIdentity),
    );
    if (!local?.alive) return;
    const weaponType = (local.weaponType || "machine_gun") as WeaponType;
    const cooldownMs = this.getWeaponCooldownMs(weaponType);
    const ownerKey = getIdentityKey(local.identity);
    const now = Date.now();
    if (now - this.lastClientShotTime < cooldownMs) return;
    this.lastClientShotTime = now;
    d.shoot({}).catch(() => {});
    this.spawnShot(weaponType, local.x, local.y, local.rotation, ownerKey);
  }

  handleShoot() {
    this.tryShoot();
  }

  spawnWallSplat(x: number, y: number) {
    const g = this.add.graphics();
    g.setDepth(1.8);
    const base = 8 + Math.random() * 6;
    const color = 0x4a5568 + Math.floor(Math.random() * 0x222222);
    g.fillStyle(color, 0.9);
    g.fillCircle(0, 0, base);
    g.fillStyle(0x2d3748, 0.6);
    g.fillCircle(-3, -2, base * 0.5);
    g.setPosition(x, y);
    this.splats.push({ graphics: g, createdAt: Date.now() });
  }

  spawnBloodSplat(
    x: number,
    y: number,
    playerKey: string,
    playerX: number,
    playerY: number,
  ) {
    const g = this.add.graphics();
    g.setDepth(1.8);
    const mainR = 6 + Math.random() * 8;
    g.fillStyle(0x991b1b, 0.95);
    g.fillCircle(0, 0, mainR);
    for (let i = 0; i < 4; i++) {
      const a = (Math.PI * 2 * i) / 4 + Math.random();
      const r = 3 + Math.random() * 5;
      const ox = Math.cos(a) * (mainR * 0.6);
      const oy = Math.sin(a) * (mainR * 0.6);
      g.fillStyle(0xdc2626, 0.85);
      g.fillCircle(ox, oy, r);
    }
    g.fillStyle(0x7f1d1d, 0.7);
    g.fillCircle(2, 1, mainR * 0.4);
    g.setPosition(x, y);
    this.splats.push({
      graphics: g,
      createdAt: Date.now(),
      attachedPlayerKey: playerKey,
      offsetX: x - playerX,
      offsetY: y - playerY,
    });
  }

  spawnShot(
    weaponType: WeaponType,
    x: number,
    y: number,
    rotation: number,
    ownerKey?: string,
  ) {
    const maxRange = getWeaponMaxRange(weaponType);
    if (weaponType === "shotgun") {
      for (let i = 0; i < SHOTGUN_PELLETS; i++) {
        const spread = (Math.random() - 0.5) * 2 * SHOTGUN_SPREAD_RAD;
        const angle = rotation + spread;
        const vx = Math.cos(angle) * BULLET_SPEED;
        const vy = Math.sin(angle) * BULLET_SPEED;
        const circle = this.add.circle(x, y, 3, 0xed8936, 1);
        circle.setDepth(2);
        this.bullets.push({
          circle,
          vx,
          vy,
          distRemaining: maxRange,
          ownerKey,
        });
      }
    } else if (weaponType === "sniper") {
      const vx = Math.cos(rotation) * (BULLET_SPEED * 0.7);
      const vy = Math.sin(rotation) * (BULLET_SPEED * 0.7);
      const circle = this.add.circle(x, y, SNIPER_RADIUS, 0x63b3ed, 1);
      circle.setDepth(2);
      this.bullets.push({
        circle,
        vx,
        vy,
        distRemaining: maxRange,
        ownerKey,
      });
    } else {
      const vx = Math.cos(rotation) * BULLET_SPEED;
      const vy = Math.sin(rotation) * BULLET_SPEED;
      const circle = this.add.circle(x, y, BULLET_RADIUS, 0xf6e05e, 1);
      circle.setDepth(2);
      this.bullets.push({
        circle,
        vx,
        vy,
        distRemaining: maxRange,
        ownerKey,
      });
    }
  }

  update() {
    if (!this.getData) return;
    const data = this.getData();
    if (!data) return;
    const {
      players: playerRows,
      localIdentity,
      moveInput,
      walls: wallRows,
    } = data;
    const localKey = localIdentity ? getIdentityKey(localIdentity) : null;

    if (wallRows.length > 0 && this.walls.length === 0) {
      wallRows.forEach((w) => {
        const rect = this.add.rectangle(
          w.x + w.width / 2,
          w.y + w.height / 2,
          w.width,
          w.height,
          0x4a5568,
          1,
        );
        rect.setDepth(0);
        this.walls.push(rect);
      });
    }

    const existingKeys = new Set(
      playerRows.map((p) => getIdentityKey(p.identity)),
    );
    this.players.forEach((_, key) => {
      if (!existingKeys.has(key)) {
        const obj = this.players.get(key);
        if (obj) obj.destroy();
        this.players.delete(key);
        const gun = this.guns.get(key);
        if (gun) {
          gun.destroy();
          this.guns.delete(key);
        }
        const decor = this.playerDecor.get(key);
        if (decor) {
          decor.destroy();
          this.playerDecor.delete(key);
        }
      }
    });

    playerRows.forEach((p) => {
      const key = getIdentityKey(p.identity);
      const fillColor = p.alive ? (p.fillColor ?? 0x38b2ac) : 0x718096;
      const strokeColor = p.strokeColor ?? 0x2c7a7b;
      const strokeWidth = p.strokeWidth ?? 2;
      const accentLineCount = Math.min(8, Math.max(0, p.accentLineCount ?? 0));

      let circle = this.players.get(key);
      if (!circle) {
        circle = this.add.circle(p.x, p.y, PLAYER_RADIUS, fillColor, 1);
        circle.setDepth(1);
        this.players.set(key, circle);
      }
      circle.setPosition(p.x, p.y);
      circle.setFillStyle(fillColor, 1);
      circle.setRotation(p.rotation);

      let decor = this.playerDecor.get(key);
      if (!decor) {
        decor = this.add.graphics();
        decor.setDepth(1.2);
        this.playerDecor.set(key, decor);
      }
      decor.clear();
      decor.setPosition(p.x, p.y);
      if (strokeWidth > 0) {
        decor.lineStyle(strokeWidth, strokeColor, 1);
        decor.strokeCircle(0, 0, PLAYER_RADIUS);
      }
      if (accentLineCount > 0) {
        decor.lineStyle(2, strokeColor, 0.8);
        for (let i = 0; i < accentLineCount; i++) {
          const angle = (Math.PI * 2 * i) / accentLineCount + p.rotation;
          const ex = Math.cos(angle) * PLAYER_RADIUS;
          const ey = Math.sin(angle) * PLAYER_RADIUS;
          decor.lineBetween(0, 0, ex, ey);
        }
      }

      const tipX = p.x + Math.cos(p.rotation) * GUN_LENGTH;
      const tipY = p.y + Math.sin(p.rotation) * GUN_LENGTH;
      let gun = this.guns.get(key);
      if (!gun) {
        gun = this.add.graphics();
        gun.setDepth(1.5);
        this.guns.set(key, gun);
      }
      gun.clear();
      gun.setPosition(0, 0);
      gun.lineStyle(5, p.alive ? (p.strokeColor ?? 0x2c7a7b) : 0x4a5568, 1);
      gun.lineBetween(p.x, p.y, tipX, tipY);

      // Spawn visible bullets for other players when we see their lastShotAt advance.
      const shotTs = p.lastShotAt?.microsSinceUnixEpoch;
      if (localKey && key !== localKey && shotTs !== undefined) {
        const lastSeen = this.lastShotAtByPlayer.get(key) ?? 0n;
        if (shotTs > lastSeen) {
          const wt = (p.weaponType || "machine_gun") as WeaponType;
          this.spawnShot(wt, p.x, p.y, p.rotation, key);
          this.lastShotAtByPlayer.set(key, shotTs);
        }
      }
    });

    // Reposition any blood splats attached to players so they move with them.
    for (const s of this.splats) {
      if (!s.attachedPlayerKey) continue;
      const circle = this.players.get(s.attachedPlayerKey);
      if (!circle) continue;
      const ox = s.offsetX ?? 0;
      const oy = s.offsetY ?? 0;
      s.graphics.setPosition(circle.x + ox, circle.y + oy);
    }

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      const dx = b.vx;
      const dy = b.vy;
      const step = Math.sqrt(dx * dx + dy * dy) || 1;
      const travel = Math.min(step, b.distRemaining);
      const prevX = b.circle.x;
      const prevY = b.circle.y;
      b.circle.x += (dx / step) * travel;
      b.circle.y += (dy / step) * travel;
      b.distRemaining -= travel;
      const bx = b.circle.x;
      const by = b.circle.y;

      let hit = false;
      for (const w of wallRows) {
        if (pointInRect(bx, by, w.x, w.y, w.width, w.height)) {
          this.spawnWallSplat(bx, by);
          hit = true;
          break;
        }
      }
      if (!hit) {
        for (const p of playerRows) {
          if (!p.alive) continue;
          const key = getIdentityKey(p.identity);
          // Do not collide the bullet with its own owner; avoids self-hits at muzzle.
          if (b.ownerKey && b.ownerKey === key) continue;
          if (pointInCircle(bx, by, p.x, p.y, PLAYER_RADIUS + BULLET_HIT_RADIUS)) {
            this.spawnBloodSplat(bx, by, key, p.x, p.y);
            if (localIdentity && p.identity.isEqual(localIdentity)) {
              this.cameras.main.shake(80, 0.004);
            }
            hit = true;
            break;
          }
        }
      }
      if (hit || b.distRemaining <= 0) {
        b.circle.destroy();
        this.bullets.splice(i, 1);
      }
    }

    const nowMs = Date.now();
    for (let i = this.splats.length - 1; i >= 0; i--) {
      const s = this.splats[i];
      if (nowMs - s.createdAt > SPLAT_LIFETIME_MS) {
        s.graphics.destroy();
        this.splats.splice(i, 1);
      }
    }

    const localPlayer = localIdentity
      ? playerRows.find((p) => p.identity.isEqual(localIdentity))
      : null;
    if (localPlayer && localPlayer.alive) {
      const circle = this.players.get(getIdentityKey(localPlayer.identity));
      if (circle) {
        this.cameras.main.startFollow(circle, true, 0.1, 0.1);
        const key = getIdentityKey(localPlayer.identity);
        // If our HP dropped since last frame, spawn a blood splat on us.
        if (this.lastLocalHp !== undefined && localPlayer.hp < this.lastLocalHp) {
          this.spawnBloodSplat(circle.x, circle.y, key, circle.x, circle.y);
          this.cameras.main.shake(100, 0.006);
        }
      }
      this.lastLocalHp = localPlayer.hp;
    } else {
      this.lastLocalHp = undefined;
    }

    if (this.isFiring && localPlayer?.alive) this.tryShoot();

    const now = Date.now();
    if (now - this.lastSendTime >= SEND_INTERVAL_MS && localPlayer?.alive) {
      this.lastSendTime = now;
      let vx = 0;
      let vy = 0;
      if (this.keys.w.isDown) vy -= 1;
      if (this.keys.s.isDown) vy += 1;
      if (this.keys.a.isDown) vx -= 1;
      if (this.keys.d.isDown) vx += 1;
      const len = Math.sqrt(vx * vx + vy * vy);
      if (len > 0) {
        vx = (vx / len) * MOVE_RATE;
        vy = (vy / len) * MOVE_RATE;
      }
      const pointer = this.input.activePointer;
      const wx = pointer.worldX;
      const wy = pointer.worldY;
      const px = localPlayer.x;
      const py = localPlayer.y;
      const rotation = Math.atan2(wy - py, wx - px);
      moveInput({ vx, vy, rotation }).catch(() => {});
    }
  }
}

export function Game() {
  const containerRef = useRef<HTMLDivElement>(null);
  const gameRef = useRef<Phaser.Game | null>(null);
  const { identity: localIdentity } = useSpacetimeDB();
  const [players] = useTable(tables.player);
  const [walls] = useTable(tables.wall);
  const moveInput = useReducer(reducers.moveInput);
  const shoot = useReducer(reducers.shoot);

  const dataRef = useRef<GameData>({
    players: [],
    walls: [],
    localIdentity: null,
    moveInput: async () => {},
    shoot: async () => {},
  });

  const getData = useCallback(() => dataRef.current, []);

  dataRef.current = {
    players: players ? [...players] : [],
    walls: walls ? [...walls] : [],
    localIdentity: localIdentity ?? null,
    moveInput,
    shoot,
  };

  useEffect(() => {
    if (!containerRef.current) return;

    const config: Phaser.Types.Core.GameConfig = {
      type: Phaser.AUTO,
      width: VIEW_WIDTH,
      height: VIEW_HEIGHT,
      parent: containerRef.current,
      backgroundColor: "#1a202c",
      physics: { default: "arcade" },
      scene: GameScene,
    };

    const game = new Phaser.Game(config);
    gameRef.current = game;

    game.events.once("ready", () => {
      (game.scene as { start: (key: string, data?: object) => void }).start(
        "Game",
        { getData },
      );
    });

    return () => {
      game.destroy(true);
      gameRef.current = null;
    };
  }, [getData, shoot]);

  return (
    <div
      ref={containerRef}
      style={{ width: VIEW_WIDTH, height: VIEW_HEIGHT }}
    />
  );
}
