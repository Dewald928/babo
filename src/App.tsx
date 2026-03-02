import React, { useState } from "react";
import "./App.css";
import { tables } from "./module_bindings";
import { useSpacetimeDB, useTable } from "spacetimedb/react";
import { Game } from "./Game";

function App() {
  const { identity, isActive: connected } = useSpacetimeDB();
  const [players] = useTable(tables.player);
  const [walls] = useTable(tables.wall); // subscribe on menu so walls load before Play
  const [playing, setPlaying] = useState(false);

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
        <button type="button" className="menu-play" onClick={() => setPlaying(true)}>
          Play
        </button>
        <p className="menu-hint">WASD move · Click to shoot · First hit wins</p>
      </div>
    );
  }

  const localPlayer = players?.find((p) => p.identity.isEqual(identity));

  const hasGameData = (walls?.length ?? 0) > 0;

  return (
    <div className="App">
      <div className="game-container">
        {!hasGameData && (
          <div className="game-loading">Loading game world...</div>
        )}
        <Game />
        <div className="hud">
          {localPlayer ? (
            localPlayer.alive ? (
              <div className="hud-hp">HP: {localPlayer.hp} / 100</div>
            ) : (
              <div className="hud-dead">Dead. Respawn in 3s...</div>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}

export default App;
