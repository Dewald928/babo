import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import App from "./App";
import { SpacetimeDBProvider } from "spacetimedb/react";
import { DbConnection } from "./module_bindings";

vi.mock("./Game", () => ({
  Game: () => React.createElement("div", { "data-testid": "game" }),
}));

describe("App Integration Test", () => {
  it("shows Connecting when not yet connected", () => {
    const connectionBuilder = DbConnection.builder()
      .withUri("ws://localhost:3000")
      .withDatabaseName("babo-mlcdi")
      .withToken(
        localStorage.getItem("ws://localhost:3000/babo-mlcdi/auth_token") || "",
      );
    render(
      <SpacetimeDBProvider connectionBuilder={connectionBuilder}>
        <App />
      </SpacetimeDBProvider>,
    );

    expect(screen.getByText(/Connecting.../i)).toBeInTheDocument();
    expect(document.querySelector(".App")).toBeInTheDocument();
  });
});
