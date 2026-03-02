import React, { useEffect, useRef, useCallback } from "react";
import Phaser from "phaser";
import { useSpacetimeDB, useTable, useReducer } from "spacetimedb/react";
import { tables, reducers } from "./module_bindings";
import type { Identity } from "spacetimedb";

const WORLD_WIDTH = 1000;
const WORLD_HEIGHT = 1000;
const VIEW_WIDTH = 800;
const VIEW_HEIGHT = 600;
const PLAYER_RADIUS = 20;
const GUN_LENGTH = 28;
const MOVE_RATE = 8;
const SEND_INTERVAL_MS = 80;
const BULLET_SPEED = 24;
const BULLET_MAX_DIST = 400;
const BULLET_RADIUS = 4;

function getIdentityKey(identity: Identity): string {
  return identity.toHexString();
}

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
}

class GameScene extends Phaser.Scene {
  declare getData: () => GameData;
  declare players: Map<string, Phaser.GameObjects.Arc>;
  declare guns: Map<string, Phaser.GameObjects.Graphics>;
  declare bullets: BulletState[];
  declare walls: Phaser.GameObjects.Rectangle[];
  declare lastSendTime: number;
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
    this.bullets = [];
    this.walls = [];
    this.lastSendTime = 0;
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

    this.input.on("pointerdown", this.handleShoot, this);
  }

  handleShoot() {
    const d = this.getData?.();
    if (!d) return;
    const local = d.players.find(
      (p) => d.localIdentity && p.identity.isEqual(d.localIdentity),
    );
    if (!local?.alive) return;
    d.shoot().catch(() => {});
    this.spawnBullet(local.x, local.y, local.rotation);
  }

  spawnBullet(x: number, y: number, rotation: number) {
    const vx = Math.cos(rotation) * BULLET_SPEED;
    const vy = Math.sin(rotation) * BULLET_SPEED;
    const circle = this.add.circle(x, y, BULLET_RADIUS, 0xf6e05e, 1);
    circle.setDepth(2);
    this.bullets.push({
      circle,
      vx,
      vy,
      distRemaining: BULLET_MAX_DIST,
    });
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
      }
    });

    playerRows.forEach((p) => {
      const key = getIdentityKey(p.identity);
      let circle = this.players.get(key);
      if (!circle) {
        circle = this.add.circle(
          p.x,
          p.y,
          PLAYER_RADIUS,
          p.alive ? 0x38b2ac : 0x718096,
          1,
        );
        circle.setDepth(1);
        this.players.set(key, circle);
      }
      circle.setPosition(p.x, p.y);
      circle.setFillStyle(p.alive ? 0x38b2ac : 0x718096, 1);
      circle.setRotation(p.rotation);

      const tipX = p.x + Math.cos(p.rotation) * GUN_LENGTH;
      const tipY = p.y + Math.sin(p.rotation) * GUN_LENGTH;
      let gun = this.guns.get(key);
      if (!gun) {
        gun = this.add.graphics();
        gun.setDepth(1.5);
        this.guns.set(key, gun);
      }
      gun.clear();
      gun.lineStyle(5, p.alive ? 0x2c7a7b : 0x4a5568, 1);
      gun.lineBetween(p.x, p.y, tipX, tipY);
    });

    for (let i = this.bullets.length - 1; i >= 0; i--) {
      const b = this.bullets[i];
      const dx = b.vx;
      const dy = b.vy;
      const step = Math.sqrt(dx * dx + dy * dy) || 1;
      const travel = Math.min(step, b.distRemaining);
      b.circle.x += (dx / step) * travel;
      b.circle.y += (dy / step) * travel;
      b.distRemaining -= travel;
      if (b.distRemaining <= 0) {
        b.circle.destroy();
        this.bullets.splice(i, 1);
      }
    }

    const localPlayer = localIdentity
      ? playerRows.find((p) => p.identity.isEqual(localIdentity))
      : null;
    if (localPlayer && localPlayer.alive) {
      const circle = this.players.get(getIdentityKey(localPlayer.identity));
      if (circle) this.cameras.main.startFollow(circle, true, 0.1, 0.1);
    }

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
