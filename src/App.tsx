import React, { useState } from "react";
import "./App.css";
import { tables, reducers } from "./module_bindings";
import { useSpacetimeDB, useTable, useReducer } from "spacetimedb/react";
import { Game } from "./Game";

function App() {
  const { identity, isActive: connected } = useSpacetimeDB();
  const [players] = useTable(tables.player);
  const [walls] = useTable(tables.wall);
  const [gameStateRows] = useTable(tables.gameState);
  const [playing, setPlaying] = useState(false);
  const selectWeapon = useReducer(reducers.selectWeapon);
  const setReady = useReducer(reducers.setReady);
  const startRound = useReducer(reducers.startRound);
  const setStyle = useReducer(reducers.setStyle);
  const setNameReducer = useReducer(reducers.setName);

  const gameState = gameStateRows?.find((r) => r.id === 1n);
  const phase = gameState?.phase ?? "lobby";
  const localPlayer = identity
    ? players?.find((p) => p.identity.isEqual(identity))
    : undefined;

  if (!connected || !identity) {
    return (
      <div className="App">
        <h1>Connecting...</h1>
      </div>
    );
  }

  if (!playing) {
    return (
      <div className="App menu">
        <h1 className="menu-title">Babo</h1>
        <p className="menu-subtitle">Top-down shooter</p>
        <div className="menu-name">
          <label htmlFor="menu-name-input">Name</label>
          <input
            id="menu-name-input"
            type="text"
            placeholder="Your name"
            maxLength={32}
            defaultValue={localPlayer?.name ?? ""}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const name = (e.target as HTMLInputElement).value.trim();
                if (name) setNameReducer({ name }).catch(() => {});
              }
            }}
            onBlur={(e) => {
              const name = e.target.value.trim();
              if (name) setNameReducer({ name }).catch(() => {});
            }}
          />
          <button
            type="button"
            className="weapon-btn"
            onClick={() => {
              const input = document.getElementById("menu-name-input") as HTMLInputElement;
              const name = input?.value.trim();
              if (name) setNameReducer({ name }).catch(() => {});
            }}
          >
            Set name
          </button>
        </div>
        <button type="button" className="menu-play" onClick={() => setPlaying(true)}>
          Play
        </button>
        <p className="menu-hint">WASD move · Click to shoot · Lobby and rounds</p>
      </div>
    );
  }
  const hasGameData = (walls?.length ?? 0) > 0;

  return (
    <div className="App">
      <div className="game-container">
        {!hasGameData && (
          <div className="game-loading">Loading game world...</div>
        )}
        <Game />
        {phase === "lobby" && (
          <div className="lobby-overlay">
            <h2>Lobby</h2>
            <p>Round {(gameState?.roundNumber ?? 0n).toString()}</p>
            <div className="lobby-name">
              <label htmlFor="lobby-name-input">Name</label>
              <input
                id="lobby-name-input"
                type="text"
                placeholder="Your name"
                maxLength={32}
                defaultValue={localPlayer?.name ?? ""}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                const name = (e.target as HTMLInputElement).value.trim();
                if (name) setNameReducer({ name }).catch(() => {});
                  }
                }}
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name) setNameReducer({ name }).catch(() => {});
                }}
              />
            </div>
            <div className="style-editor">
              <label>
                Fill:{" "}
                <input
                  type="color"
                  value={
                    localPlayer?.fillColor != null
                      ? "#" + (localPlayer.fillColor >>> 0).toString(16).padStart(6, "0")
                      : "#38b2ac"
                  }
                  onChange={(e) => {
                    const hex = parseInt(e.target.value.slice(1), 16);
                    setStyle({
                      fillColor: hex,
                      strokeColor: localPlayer?.strokeColor,
                      strokeWidth: localPlayer?.strokeWidth,
                      accentLineCount: localPlayer?.accentLineCount,
                    }).catch(() => {});
                  }}
                />
              </label>
              <label>
                Stroke:{" "}
                <input
                  type="color"
                  value={
                    localPlayer?.strokeColor != null
                      ? "#" + (localPlayer.strokeColor >>> 0).toString(16).padStart(6, "0")
                      : "#2c7a7b"
                  }
                  onChange={(e) => {
                    const hex = parseInt(e.target.value.slice(1), 16);
                    setStyle({
                      fillColor: localPlayer?.fillColor,
                      strokeColor: hex,
                      strokeWidth: localPlayer?.strokeWidth,
                      accentLineCount: localPlayer?.accentLineCount,
                    }).catch(() => {});
                  }}
                />
              </label>
              <label>
                Stroke width:{" "}
                <input
                  type="range"
                  min={0}
                  max={10}
                  step={1}
                  value={localPlayer?.strokeWidth ?? 2}
                  onChange={(e) => {
                    setStyle({
                      fillColor: localPlayer?.fillColor,
                      strokeColor: localPlayer?.strokeColor,
                      strokeWidth: Number(e.target.value),
                      accentLineCount: localPlayer?.accentLineCount,
                    }).catch(() => {});
                  }}
                />
              </label>
              <label>
                Accent lines:{" "}
                <select
                  value={localPlayer?.accentLineCount ?? 0}
                  onChange={(e) => {
                    setStyle({
                      fillColor: localPlayer?.fillColor,
                      strokeColor: localPlayer?.strokeColor,
                      strokeWidth: localPlayer?.strokeWidth,
                      accentLineCount: Number(e.target.value),
                    }).catch(() => {});
                  }}
                >
                  {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <ul className="lobby-players">
              {players?.map((p) => (
                <li key={p.identity.toHexString()}>
                  {p.name ?? "Anonymous"} {p.ready ? "✓ Ready" : ""}
                </li>
              ))}
            </ul>
            <div className="lobby-actions">
              <button
                type="button"
                className="weapon-btn"
                onClick={() => setReady({ ready: !localPlayer?.ready }).catch(() => {})}
              >
                {localPlayer?.ready ? "Not ready" : "Ready"}
              </button>
              <button
                type="button"
                className="menu-play"
                onClick={() => startRound().catch(() => {})}
              >
                Start round
              </button>
            </div>
          </div>
        )}
        {phase === "round_end" && (
          <div className="scoreboard-overlay">
            <h2>Round end</h2>
            <table className="scoreboard-table">
              <thead>
                <tr>
                  <th>Player</th>
                  <th>Kills</th>
                  <th>Deaths</th>
                </tr>
              </thead>
              <tbody>
                {players
                  ?.slice()
                  .sort((a, b) => (b.kills ?? 0) - (a.kills ?? 0))
                  .map((p) => (
                    <tr key={p.identity.toHexString()}>
                      <td>{p.name ?? "Anonymous"}</td>
                      <td>{p.kills ?? 0}</td>
                      <td>{p.deaths ?? 0}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="hud">
          {phase === "playing" && localPlayer ? (
            localPlayer.alive ? (
              <div className="hud-hp">HP: {localPlayer.hp} / 100</div>
            ) : (
              <div className="hud-dead">
                <div>Dead. Respawn in 3s...</div>
                <div className="weapon-picker">
                  Pick weapon:
                  <button
                    type="button"
                    className="weapon-btn"
                    onClick={() => selectWeapon({ weaponType: "shotgun" }).catch(() => {})}
                  >
                    Shotgun
                  </button>
                  <button
                    type="button"
                    className="weapon-btn"
                    onClick={() => selectWeapon({ weaponType: "machine_gun" }).catch(() => {})}
                  >
                    Machine gun
                  </button>
                  <button
                    type="button"
                    className="weapon-btn"
                    onClick={() => selectWeapon({ weaponType: "sniper" }).catch(() => {})}
                  >
                    Sniper
                  </button>
                </div>
              </div>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default App;
