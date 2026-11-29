import net from "node:net";
import { describe, expect, it } from "vitest";

describe("test environment", () => {
  it("blocks fetch", () => {
    expect(() => fetch("http://127.0.0.1:11434/api/tags")).toThrow(/network access is disabled/);
  });
  it("blocks raw sockets", () => {
    expect(() => new net.Socket().connect(80, "127.0.0.1")).toThrow(/network access is disabled/);
  });
});
