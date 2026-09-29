import { EventEmitter } from "node:events";

import { afterEach, describe, expect, it } from "vitest";

import {
  createNetworkPrinter,
  getNetworkStatus
} from "../../src/transports/network/index.js";
import type { NetworkSocket } from "../../src/transports/network/types.js";
import {
  closeAllSerialSessions,
  createSerialPrinter,
  getSerialStatus
} from "../../src/transports/serial/index.js";
import type {
  SerialOpenOptions,
  SerialPortConnection
} from "../../src/transports/serial/types.js";

describe("printer transport safety", () => {
  afterEach(async () => {
    await closeAllSerialSessions().catch(() => undefined);
  });

  it.each([
    ["drain-first", "drain-first"],
    ["callback-first", "callback-first"],
    ["write-true", "write-true"]
  ] as const)("waits for both TCP write signals (%s)", async (_label, order) => {
    const socket = new ControlledNetworkSocket(order);
    const printer = createNetworkPrinter(
      {
        type: "network",
        host: `${order}.invalid`,
        timeoutMs: 100,
        settleMs: 0,
        retry: { retries: 0 }
      },
      {
        createConnection: () => {
          socket.start();
          return socket;
        }
      }
    );
    let settled = false;
    const pending = printer.print(Uint8Array.from([1, 2, 3])).then((result) => {
      settled = true;
      return result;
    });

    await socket.writeStarted;

    if (order === "drain-first") {
      socket.emit("drain");
      await flushAsyncWork();
      expect(settled).toBe(false);
      socket.completeWrite();
    } else if (order === "callback-first") {
      socket.completeWrite();
      await flushAsyncWork();
      expect(settled).toBe(false);
      socket.emit("drain");
    } else {
      await flushAsyncWork();
      expect(settled).toBe(false);
      socket.completeWrite();
    }

    await expect(pending).resolves.toMatchObject({
      ok: true,
      bytesWritten: 3
    });
  });

  it("does not retry a TCP write whose first chunk may have reached the printer", async () => {
    const sockets: UncertainNetworkSocket[] = [];
    const printer = createNetworkPrinter(
      {
        type: "network",
        host: "partial.invalid",
        timeoutMs: 100,
        settleMs: 0,
        retry: { retries: 3, minDelayMs: 0 }
      },
      {
        createConnection: () => {
          const socket = new UncertainNetworkSocket();
          sockets.push(socket);
          socket.start();
          return socket;
        },
        sleep: async () => {}
      }
    );

    await expect(printer.print(Uint8Array.from([1, 2, 3]))).rejects.toMatchObject({
      retryable: false,
      partial: true,
      bytesWritten: 0
    });
    expect(sockets).toHaveLength(1);
  });

  it("rejects a short network status response", async () => {
    let connections = 0;
    const printer = createNetworkPrinter(
      {
        type: "network",
        host: "short-status.invalid",
        timeoutMs: 15,
        settleMs: 0,
        deliveryMode: "status",
        retry: { retries: 3 }
      },
      {
        createConnection: () => {
          connections += 1;
          const socket = new ShortStatusNetworkSocket();
          socket.start();
          return socket;
        },
        sleep: async () => {}
      }
    );

    await expect(printer.print(Uint8Array.from([1, 2, 3]))).rejects.toMatchObject({
      partial: true,
      retryable: false,
      bytesWritten: 3
    });
    expect(connections).toBe(1);

    await expect(
      getNetworkStatus(
        {
          type: "network",
          host: "short-status.invalid",
          timeoutMs: 15,
          retry: { retries: 0 }
        },
        {
          createConnection: () => {
            const socket = new ShortStatusNetworkSocket();
            socket.start();
            return socket;
          }
        }
      )
    ).rejects.toMatchObject({ code: "ERR_CONNECTION_TIMEOUT" });
  });

  it("waits for delayed Serial status bytes after the write callback", async () => {
    const status = await getSerialStatus(
      {
        type: "serial",
        path: "STATUS-DELAYED",
        timeoutMs: 100
      },
      { SerialPort: DelayedStatusPort }
    );

    expect(status.source).toBe("escpos");
    expect(status.raw).toMatchObject({
      dleEot1: 0x16,
      dleEot4: 0x12
    });
  });

  it("rejects incomplete Serial status bytes", async () => {
    await expect(
      getSerialStatus(
        {
          type: "serial",
          path: "STATUS-SHORT",
          timeoutMs: 15
        },
        { SerialPort: ShortStatusPort }
      )
    ).rejects.toMatchObject({ code: "ERR_SERIAL_TIMEOUT" });
  });

  it("closes a Serial port that opens after the operation timed out", async () => {
    LateOpenPort.instances = [];
    const printer = createSerialPrinter(
      {
        type: "serial",
        path: "LATE-OPEN",
        timeoutMs: 5
      },
      { SerialPort: LateOpenPort }
    );

    await expect(printer.print(Uint8Array.from([1]))).rejects.toMatchObject({
      code: "ERR_SERIAL_TIMEOUT"
    });
    await wait(40);
    await closeAllSerialSessions();

    expect(LateOpenPort.instances).toHaveLength(1);
    expect(LateOpenPort.instances[0]?.closed).toBe(true);
  });

  it("reuses a Serial session when only per-receipt timing changes", async () => {
    ReusablePort.instances = [];
    const firstPrinter = createSerialPrinter(
      {
        type: "serial",
        path: "REUSE",
        timeoutMs: 100,
        idleCloseMs: 1_000
      },
      { SerialPort: ReusablePort }
    );
    const secondPrinter = createSerialPrinter(
      {
        type: "serial",
        path: "REUSE",
        timeoutMs: 200,
        chunkSize: 1,
        idleCloseMs: 1_000
      },
      { SerialPort: ReusablePort }
    );

    await firstPrinter.print(Uint8Array.from([1]));
    await secondPrinter.print(Uint8Array.from([2, 3]));

    expect(ReusablePort.instances).toHaveLength(1);
    await firstPrinter.close();
  });
});

async function flushAsyncWork(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function wait(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}

type WriteOrder = "drain-first" | "callback-first" | "write-true";

class ControlledNetworkSocket extends EventEmitter implements NetworkSocket {
  destroyed = false;
  callback?: (error?: Error | null) => void;
  readonly writeStarted: Promise<void>;
  private resolveWriteStarted: () => void = () => {};

  constructor(private readonly order: WriteOrder) {
    super();
    this.writeStarted = new Promise((resolve) => {
      this.resolveWriteStarted = resolve;
    });
  }

  start(): void {
    queueMicrotask(() => this.emit("connect"));
  }

  write(_data: Uint8Array, callback: (error?: Error | null) => void): boolean {
    this.callback = callback;
    this.resolveWriteStarted();
    return this.order === "write-true";
  }

  completeWrite(): void {
    this.callback?.();
  }

  end(): this {
    this.emit("finish");
    this.emit("end");
    this.destroyed = true;
    this.emit("close", false);

    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class UncertainNetworkSocket extends EventEmitter implements NetworkSocket {
  destroyed = false;

  constructor() {
    super();
  }

  start(): void {
    queueMicrotask(() => this.emit("connect"));
  }

  write(_data: Uint8Array, callback: (error?: Error | null) => void): boolean {
    queueMicrotask(() => callback(new Error("receiver reset after accepting bytes")));
    return false;
  }

  end(): this {
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class ShortStatusNetworkSocket extends EventEmitter implements NetworkSocket {
  destroyed = false;

  constructor() {
    super();
  }

  start(): void {
    queueMicrotask(() => this.emit("connect"));
  }

  write(data: Uint8Array, callback: (error?: Error | null) => void): boolean {
    queueMicrotask(() => {
      callback();

      if (data[0] === 0x10) {
        this.emit("data", Uint8Array.from([0x16]));
      }
    });
    return true;
  }

  end(): this {
    return this;
  }

  destroy(): this {
    this.destroyed = true;
    return this;
  }
}

class DelayedStatusPort extends EventEmitter implements SerialPortConnection {
  static async list(): Promise<Array<{ path: string }>> {
    return [];
  }

  isOpen = false;

  constructor(readonly options: SerialOpenOptions) {
    super();
  }

  open(callback: (error?: Error | null) => void): void {
    this.isOpen = true;
    callback();
  }

  write(data: Uint8Array, callback: (error?: Error | null) => void): void {
    callback();

    if (data[0] === 0x10) {
      setImmediate(() => this.emit("data", Uint8Array.from([0x16, 0x12, 0x12, 0x12])));
    }
  }

  drain(callback: (error?: Error | null) => void): void {
    callback();
  }

  close(callback: (error?: Error | null) => void): void {
    this.isOpen = false;
    callback();
  }
}

class ShortStatusPort extends DelayedStatusPort {
  override write(data: Uint8Array, callback: (error?: Error | null) => void): void {
    callback();

    if (data[0] === 0x10) {
      setImmediate(() => this.emit("data", Uint8Array.from([0x16])));
    }
  }
}

class LateOpenPort extends EventEmitter implements SerialPortConnection {
  static instances: LateOpenPort[] = [];
  static async list(): Promise<Array<{ path: string }>> {
    return [];
  }

  isOpen = false;
  closed = false;

  constructor(readonly options: SerialOpenOptions) {
    super();
    LateOpenPort.instances.push(this);
  }

  open(callback: (error?: Error | null) => void): void {
    setTimeout(() => {
      this.isOpen = true;
      callback();
    }, 25);
  }

  write(_data: Uint8Array, callback: (error?: Error | null) => void): void {
    callback();
  }

  drain(callback: (error?: Error | null) => void): void {
    callback();
  }

  close(callback: (error?: Error | null) => void): void {
    this.isOpen = false;
    this.closed = true;
    callback();
  }
}

class ReusablePort extends EventEmitter implements SerialPortConnection {
  static instances: ReusablePort[] = [];
  static async list(): Promise<Array<{ path: string }>> {
    return [];
  }

  isOpen = false;

  constructor(readonly options: SerialOpenOptions) {
    super();
    ReusablePort.instances.push(this);
  }

  open(callback: (error?: Error | null) => void): void {
    this.isOpen = true;
    callback();
  }

  write(_data: Uint8Array, callback: (error?: Error | null) => void): void {
    callback();
  }

  drain(callback: (error?: Error | null) => void): void {
    callback();
  }

  close(callback: (error?: Error | null) => void): void {
    this.isOpen = false;
    callback();
  }
}
