import { EventEmitter } from "node:events";
import net from "node:net";

import { describe, expect, it } from "vitest";

import { PrinterError } from "#core";

import { createNetworkPrinter } from "../../src/transports/network/index.js";

describe("network delivery completion", () => {
  it("keeps the next receipt queued while the first receiver is paused or withholds its FIN", async () => {
    const firstData = Buffer.alloc(27_384, 0x41);
    const secondData = Buffer.alloc(27_300, 0x42);
    const firstWritten = deferred();
    const firstConnected = deferred();
    const firstReceived = deferred();
    const received: Buffer[][] = [];
    let firstSocket: net.Socket | undefined;
    let peerFinished = false;
    let overlapped = false;
    const server = await startServer((socket, index) => {
      const chunks: Buffer[] = [];
      received.push(chunks);
      socket.on("data", chunk => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      if (index === 0) {
        firstSocket = socket;
        socket.pause();
        socket.on("end", firstReceived.resolve);
        firstConnected.resolve();
      } else {
        overlapped ||= !peerFinished;
        socket.on("end", () => socket.end());
      }
    });
    const clients: net.Socket[] = [];
    const printer = createNetworkPrinter(target(server.port), {
      createConnection(options) {
        const socket = net.createConnection(options);
        clients.push(socket);
        if (clients.length === 1) {
          observeWrites(socket, firstData.length, firstWritten.resolve);
        }
        return socket;
      }
    });
    let firstSettled = false;
    const first = printer.print(firstData).finally(() => { firstSettled = true; });
    const second = printer.print(secondData);
    const outcomes = Promise.allSettled([first, second]);

    try {
      // Both writes fit the local socket buffer even though the receiver is paused.
      await firstWritten.promise;
      await firstConnected.promise;
      await nextTurn();
      expect(firstSettled).toBe(false);
      expect(clients).toHaveLength(1);

      firstSocket!.resume();
      await firstReceived.promise;
      expect(Buffer.concat(received[0]!)).toEqual(firstData);
      await nextTurn();
      expect(firstSettled).toBe(false);
      expect(clients).toHaveLength(1);

      // A local write/finish or the peer receiving our FIN must not release the queue.
      peerFinished = true;
      firstSocket!.end();
      const results = await Promise.all([first, second]);
      expect(results.map(result => result.bytesWritten)).toEqual([27_384, 27_300]);
      expect(Buffer.concat(received[1]!)).toEqual(secondData);
      expect(overlapped).toBe(false);
      expect(clients).toHaveLength(2);
    } finally {
      await printer.close();
      for (const socket of clients) socket.destroy();
      await server.close();
      await outcomes;
    }
  });

  it("rejects a reset after local writes completed instead of reporting transmitted or retrying", async () => {
    const received = deferred();
    let peer: net.Socket | undefined;
    const server = await startServer(socket => {
      peer = socket;
      socket.on("data", () => {});
      socket.on("end", received.resolve);
    });
    const printer = createNetworkPrinter(target(server.port));
    const pending = printer.print(Buffer.alloc(27_300, 0x42));
    const outcome = pending.catch(error => error);

    try {
      await received.promise;
      peer!.resetAndDestroy();
      const error: unknown = await outcome;
      expect(error).toBeInstanceOf(PrinterError);
      expect(error).toMatchObject({ partial: true, retryable: false });
      expect(server.connectionCount()).toBe(1);
    } finally {
      await printer.close();
      await server.close();
      await outcome;
    }
  });

  it("bounds a half-open peer that never sends FIN and does not retry uncertain delivery", async () => {
    let received = 0;
    const server = await startServer(socket => {
      socket.on("data", chunk => { received += chunk.length; });
      // allowHalfOpen keeps the printer side open after the client finishes writing.
    });
    const printer = createNetworkPrinter({ ...target(server.port), timeoutMs: 100 });
    const pending = printer.print(Buffer.alloc(27_300, 0x42));
    const outcome = pending.catch(error => error);

    try {
      const error: unknown = await outcome;
      expect(error).toBeInstanceOf(PrinterError);
      expect(error).toMatchObject({
        code: "ERR_DELIVERY_UNCONFIRMED",
        partial: true,
        retryable: false,
        bytesWritten: 27_300
      });
      expect(received).toBe(27_300);
      expect(server.connectionCount()).toBe(1);
    } finally {
      await printer.close();
      await server.close();
      await outcome;
    }
  });

  it("accepts a ready status response as delivery proof when the peer never sends FIN", async () => {
    // Unsolicited ASB and XON bytes before the reply must not be read as the status.
    const server = await startStatusServer([0x10, 0x00, 0x00, 0x0f, 0x11, 0x12, 0x12, 0x12, 0x12]);
    const printer = createNetworkPrinter({
      ...target(server.port),
      timeoutMs: 100,
      deliveryMode: "status"
    });

    try {
      const result = await printer.print(Buffer.alloc(27_300, 0x42));
      expect(result).toMatchObject({ bytesWritten: 27_300, delivery: { stage: "acknowledged" } });
      expect(server.connectionCount()).toBe(1);
    } finally {
      await printer.close();
      await server.close();
    }
  });

  it.each([
    ["paper out", [0x1a, 0x32, 0x12, 0x7e], { paperOut: true, online: false }],
    ["cover open", [0x1a, 0x16, 0x12, 0x12], { coverOpen: true }],
    ["device error", [0x12, 0x12, 0x1a, 0x12], { error: true }]
  ])("rejects a %s status without resending the receipt", async (reason, response, cause) => {
    const server = await startStatusServer(response);
    const printer = createNetworkPrinter({ ...target(server.port), deliveryMode: "status" });

    try {
      const error: unknown = await printer.print(Buffer.from("receipt")).catch(caught => caught);
      expect(error).toBeInstanceOf(PrinterError);
      expect(error).toMatchObject({
        code: "ERR_PRINTER_NOT_READY",
        message: expect.stringContaining(reason) as string,
        partial: true,
        retryable: false,
        bytesWritten: 7,
        cause
      });
      expect(server.connectionCount()).toBe(1);
    } finally {
      await printer.close();
      await server.close();
    }
  });

  it("keeps printing when the status only reports that paper is running low", async () => {
    const server = await startStatusServer([0x12, 0x12, 0x12, 0x1e]);
    const printer = createNetworkPrinter({
      ...target(server.port),
      timeoutMs: 100,
      deliveryMode: "status"
    });

    try {
      const result = await printer.print(Buffer.from("receipt"));
      expect(result.delivery.stage).toBe("acknowledged");
    } finally {
      await printer.close();
      await server.close();
    }
  });

  it("drains unsolicited printer bytes so write mode can observe the peer FIN", async () => {
    const data = Buffer.from("receipt");
    const received: Buffer[] = [];
    const server = await startServer(socket => {
      socket.on("data", chunk => received.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      socket.on("end", () => socket.end(Buffer.from([0x16, 0x12, 0x12, 0x12])));
    });
    const printer = createNetworkPrinter(target(server.port));

    try {
      const result = await printer.print(data);
      expect(Buffer.concat(received)).toEqual(data);
      expect(result).toMatchObject({
        ok: true,
        bytesWritten: data.byteLength,
        delivery: { stage: "transmitted" }
      });
      expect(server.connectionCount()).toBe(1);
    } finally {
      await printer.close();
      await server.close();
    }
  });

  it("rejects a peer FIN before the last write is confirmed without resending", async () => {
    const peerEnded = deferred();
    const peerConnected = deferred();
    let peer: net.Socket | undefined;
    let releaseWrite: (() => void) | undefined;
    const writeHeld = deferred();
    const server = await startServer(socket => {
      peer = socket;
      socket.on("data", () => {});
      peerConnected.resolve();
    });
    const clients: net.Socket[] = [];
    const printer = createNetworkPrinter(target(server.port), {
      createConnection(options) {
        const socket = net.createConnection({ ...options, allowHalfOpen: true });
        clients.push(socket);
        socket.once("end", peerEnded.resolve);
        const write = socket.write.bind(socket);
        socket.write = ((data: Uint8Array, callback: (error?: Error | null) => void) =>
          write(data, error => {
            releaseWrite = () => {
              releaseWrite = undefined;
              callback(error);
            };
            writeHeld.resolve();
          })) as typeof socket.write;
        return socket;
      }
    });
    const pending = printer.print(Buffer.alloc(3, 0x42));
    const outcome = pending.catch(error => error);

    try {
      await writeHeld.promise;
      await peerConnected.promise;
      peer!.end();
      await peerEnded.promise;
      releaseWrite!();
      const error: unknown = await outcome;
      expect(error).toBeInstanceOf(PrinterError);
      expect(error).toMatchObject({ partial: true, retryable: false });
      expect(server.connectionCount()).toBe(1);
    } finally {
      releaseWrite?.();
      await printer.close();
      for (const socket of clients) socket.destroy();
      await server.close();
      await outcome;
    }
  });

  for (const boundary of ["write-reset", "write-close", "end-reset"] as const) {
    it(`does not lose a ${boundary} event between write confirmation and graceful shutdown`, async () => {
      let connections = 0;
      const printer = createNetworkPrinter(target(9100), {
        createConnection() {
          connections++;
          return new BoundarySocket(boundary);
        }
      });

      await expect(printer.print(Buffer.from("receipt"))).rejects.toMatchObject({
        partial: true,
        retryable: false
      });
      expect(connections).toBe(1);
    });
  }
});

class BoundarySocket extends EventEmitter {
  destroyed = false;
  writableFinished = false;
  readableEnded = false;

  constructor(private readonly boundary: "write-reset" | "write-close" | "end-reset") {
    super();
    queueMicrotask(() => this.emit("connect"));
  }

  write(_data: Uint8Array, callback: (error?: Error | null) => void) {
    setImmediate(() => {
      callback();
      // Resolving the write promise removes its listeners before the next await resumes.
      if (this.boundary === "write-reset") this.emit("error", resetError());
      if (this.boundary === "write-close") this.destroy();
    });
    return true;
  }

  end() {
    this.writableFinished = true;
    this.emit("finish");
    if (this.boundary === "end-reset") this.emit("error", resetError());
    this.destroy();
    return this;
  }

  resume() { return this; }

  destroy() {
    if (!this.destroyed) {
      this.destroyed = true;
      this.emit("close");
    }
    return this;
  }
}

function resetError() {
  return Object.assign(new Error("printer reset"), { code: "ECONNRESET" });
}

function target(port: number) {
  return {
    type: "network" as const,
    host: "127.0.0.1",
    port,
    timeoutMs: 2_000,
    settleMs: 0,
    retry: { retries: 3, minDelayMs: 0, maxDelayMs: 0 }
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function nextTurn() {
  return new Promise<void>(resolve => setImmediate(resolve));
}

function observeWrites(socket: net.Socket, expected: number, done: () => void) {
  let written = 0;
  const write = socket.write.bind(socket);
  socket.write = ((data: Uint8Array, callback: (error?: Error | null) => void) =>
    write(data, error => {
      callback(error);
      written += data.byteLength;
      if (written === expected) done();
    })) as typeof socket.write;
}

// Replies once the status query (DLE EOT) arrives and never closes its side.
function startStatusServer(response: number[]) {
  return startServer(socket => {
    let replied = false;
    socket.on("data", chunk => {
      if (!replied && Buffer.from(chunk).includes(Buffer.from([0x10, 0x04]))) {
        replied = true;
        socket.write(Buffer.from(response));
      }
    });
  });
}

async function startServer(onConnection: (socket: net.Socket, index: number) => void) {
  const sockets = new Set<net.Socket>();
  let connections = 0;
  const server = net.createServer({ allowHalfOpen: true }, socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
    onConnection(socket, connections++);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    connectionCount: () => connections,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  };
}
