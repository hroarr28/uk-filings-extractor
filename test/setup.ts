// Tests must never touch the network or a model server. Any attempt fails loudly.
import net from "node:net";

const blocked = (what: string) => () => {
  throw new Error(`network access is disabled in tests (${what})`);
};

globalThis.fetch = blocked("fetch") as unknown as typeof fetch;
net.Socket.prototype.connect = blocked(
  "net.Socket.connect",
) as unknown as typeof net.Socket.prototype.connect;
