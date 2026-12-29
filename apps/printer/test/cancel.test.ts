import net from "node:net";

import { describe, expect, it } from "vitest";

import {
  isPrinterError,
  print,
  type BluetoothBleAdapter,
  type BluetoothBleConnection,
  type CupsCommandRequest,
  type SerialPortConstructor,
  type WinspoolBinding,
  type WinspoolPrintRawOptions
} from "../src/index.js";
import { NodeCupsCommandRunner } from "../src/transports/cups/internal/runner.js";
import type { SerialCallback } from "../src/transports/serial/types.js";

const data  = Uint8Array.from([1, 2, 3, 4]);
const never = <T>(): Promise<T> => new Promise<T>(() => {});

describe("print cancellation", () => {
  it("does not start a print that was already canceled", async () => {
    let calls = 0;
    const winspool = createBinding(() => {
      calls += 1;
      return Promise.resolve({ bytesWritten: 4 });
    });

    await expectPrinterError(
      print(systemTarget("aborted"), data, { system: { platform: "win32", winspool }, signal: AbortSignal.abort() }),
      { code: "ERR_PRINT_CANCELED", partial: false }
    );
    expect(calls).toBe(0);
  });

  it("removes a queued print without affecting its neighbors", async () => {
    const printed: number[] = [];
    const firstRelease = deferred();
    const winspool = createBinding(async (options) => {
      const id = options.data[0]!;
      if (id === 1) await firstRelease.promise;
      printed.push(id);
      return { bytesWritten: 1 };
    });
    const system     = { platform: "win32" as const, winspool };
    const controller = new AbortController();
    const target     = systemTarget("queued");
    const first      = print(target, Uint8Array.from([1]), { system });
    const second     = print(target, Uint8Array.from([2]), { system, signal: controller.signal });
    const third      = print(target, Uint8Array.from([3]), { system });

    await delay(10);
    controller.abort("customer canceled");
    // 첫 출력이 끝나지 않아도 대기 중인 출력의 취소는 바로 알려야 합니다
    await expectPrinterError(second, { code: "ERR_PRINT_CANCELED", partial: false, cause: "customer canceled" });
    firstRelease.resolve();
    await Promise.all([first, third]);
    expect(printed).toEqual([1, 3]);
  });

  it("closes the network connection and does not retry", async () => {
    let connections = 0;
    const closed = deferred();
    const server = net.createServer({ allowHalfOpen: true }, (socket) => {
      connections += 1;
      socket.on("error", () => {});
      socket.on("data", () => controller.abort());
      socket.on("close", closed.resolve);
      socket.on("end", () => setTimeout(() => socket.destroy(), 20));
    });
    const controller = new AbortController();

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const { port } = server.address() as net.AddressInfo;

      await expectPrinterError(
        print({ type: "network", host: "127.0.0.1", port }, data, { signal: controller.signal }),
        { code: "ERR_PRINT_CANCELED", partial: true, retryable: false, bytesWritten: 4 }
      );
      await closed.promise;
      expect(connections).toBe(1);
    } finally {
      server.close();
    }
  });

  it("stops waiting for a network retry", async () => {
    const controller = new AbortController();
    let connections  = 0;

    await expectPrinterError(
      print({ type: "network", host: "127.0.0.1", port: 9 }, data, {
        signal : controller.signal,
        network: {
          createConnection: () => {
            connections += 1;
            const socket = new net.Socket();
            queueMicrotask(() => socket.destroy(Object.assign(new Error("refused"), { code: "ECONNREFUSED" })));
            return socket;
          },
          sleep: () => {
            controller.abort();
            return never();
          }
        }
      }),
      { code: "ERR_PRINT_CANCELED", partial: false }
    );
    expect(connections).toBe(1);
  });

  it("stops serial chunks, closes the port, and allows the next print", async () => {
    const controller = new AbortController();
    const ports: FakeSerialPort[] = [];
    const chunks: number[][] = [];

    class FakeSerialPort {
      isOpen = false;
      static list() { return Promise.resolve([]); }
      constructor() { ports.push(this); }
      open(done: SerialCallback) { this.isOpen = true; done(); }
      write(chunk: Uint8Array, done: SerialCallback) {
        chunks.push(Array.from(chunk));
        // 두 번째 청크는 흐름 제어로 멈춘 포트처럼 끝나지 않습니다
        if (chunks.length === 2) controller.abort();
        else done();
      }
      drain(done: SerialCallback) { done(); }
      close(done: SerialCallback) { this.isOpen = false; done(); }
    }

    const serial = { SerialPort: FakeSerialPort as unknown as SerialPortConstructor };
    const target = { type: "serial" as const, path: "COM_CANCEL", chunkSize: 2 };

    await expectPrinterError(print(target, data, { serial, signal: controller.signal }), {
      code: "ERR_PRINT_CANCELED", partial: true, bytesWritten: 2
    });
    expect(ports[0]?.isOpen).toBe(false);

    await expect(print(target, Uint8Array.from([9]), { serial })).resolves.toMatchObject({ bytesWritten: 1 });
    expect(chunks).toEqual([[1, 2], [3, 4], [9]]);
  });

  it("cancels a CUPS submission and passes the signal to the runner", async () => {
    const controller = new AbortController();
    let received: CupsCommandRequest | undefined;

    await expectPrinterError(
      print({ type: "cups", printerName: "cancel" }, data, {
        signal: controller.signal,
        cups  : {
          platform: "linux",
          runner  : {
            run(request) {
              received = request;
              queueMicrotask(() => controller.abort());
              return never();
            }
          }
        }
      }),
      { code: "ERR_PRINT_CANCELED", partial: true }
    );
    expect(received?.signal).toBe(controller.signal);
  });

  it("kills the CUPS process when the signal aborts", async () => {
    const controller = new AbortController();
    const running    = new NodeCupsCommandRunner().run({
      command  : process.execPath,
      args     : ["-e", "setInterval(() => {}, 1000)"],
      timeoutMs: 30_000,
      signal   : controller.signal
    });

    setTimeout(() => controller.abort(), 50);
    await expect(running).resolves.toMatchObject({ timedOut: false, exitCode: null });
  });

  it("stops BLE chunks and closes the connection", async () => {
    const controller = new AbortController();
    let writes       = 0;
    let closed       = false;
    const ble: BluetoothBleAdapter = {
      connect: () => Promise.resolve({
        write: () => {
          writes += 1;
          controller.abort();
          return never<void>();
        },
        close: () => {
          closed = true;
          return Promise.resolve();
        }
      })
    };

    await expectPrinterError(
      print({ ...bleTarget("cancel"), chunkSize: 2 }, data, { bluetooth: { ble }, signal: controller.signal }),
      { code: "ERR_PRINT_CANCELED", partial: true, bytesWritten: 0 }
    );
    expect(writes).toBe(1);
    expect(closed).toBe(true);
  });

  it("signals the winspool worker and reports what it wrote", async () => {
    const controller = new AbortController();
    const winspool   = createBinding(async (options) => {
      queueMicrotask(() => controller.abort());
      while (options.cancelFlag?.[0] === 0) await delay(1);
      throw Object.assign(new Error("canceled"), { code: "ERR_PRINT_CANCELED", bytesWritten: 0 });
    });

    await expectPrinterError(
      print(systemTarget("native-cancel"), data, {
        system: { platform: "win32", winspool },
        signal: controller.signal
      }),
      { code: "ERR_PRINT_CANCELED", partial: false }
    );
  });

  it("reports success when winspool finished before it saw the cancellation", async () => {
    const controller = new AbortController();
    const winspool   = createBinding(async () => {
      controller.abort();
      await delay(5);
      return { jobId: 7, bytesWritten: 4 };
    });

    await expect(print(systemTarget("late-cancel"), data, {
      system: { platform: "win32", winspool },
      signal: controller.signal
    })).resolves.toMatchObject({ jobId: 7 });
  });
});

describe("print timeouts", () => {
  it("releases the winspool queue when a native call never returns", async () => {
    let calls = 0;
    const winspool = createBinding(() => (calls += 1) === 1 ? never() : Promise.resolve({ bytesWritten: 4 }));
    const system   = { platform: "win32" as const, winspool };
    const target   = { ...systemTarget("hung"), timeoutMs: 20 };
    const first    = expectPrinterError(print(target, data, { system }), {
      code: "ERR_WRITE_TIMEOUT", partial: true, retryable: false
    });

    await expect(print(target, data, { system })).resolves.toMatchObject({ bytesWritten: 4 });
    await first;
  });

  it("closes a BLE connection that opens after the timeout", async () => {
    let closed = 0;
    const ble: BluetoothBleAdapter = {
      async connect() {
        await delay(40);
        return createConnection(() => {
          closed += 1;
          return Promise.resolve();
        });
      }
    };

    await expectPrinterError(print({ ...bleTarget("late"), timeoutMs: 10 }, data, { bluetooth: { ble } }), {
      code: "ERR_CONNECTION_TIMEOUT"
    });
    await delay(60);
    expect(closed).toBe(1);
  });

  it("does not block on a BLE close that never finishes", async () => {
    const ble: BluetoothBleAdapter = { connect: () => Promise.resolve(createConnection(never)) };

    await expect(print({ ...bleTarget("close"), timeoutMs: 10 }, data, { bluetooth: { ble } }))
      .resolves.toMatchObject({ bytesWritten: 4 });
  });

  it("marks a timed out CUPS submission as possibly printed", async () => {
    await expectPrinterError(
      print({ type: "cups", printerName: "timeout" }, data, {
        cups: {
          platform: "linux",
          runner  : {
            run: () => Promise.resolve({ stdout: "", stderr: "", exitCode: null, signal: "SIGTERM", timedOut: true })
          }
        }
      }),
      { code: "ERR_CUPS_COMMAND_FAILED", partial: true, retryable: false }
    );
  });
});

// Test helpers

async function expectPrinterError(promise: Promise<unknown>, expected: object): Promise<void> {
  const error: unknown = await promise.then(() => undefined, (caught: unknown) => caught);

  expect(isPrinterError(error)).toBe(true);
  expect(error).toMatchObject(expected);
}

function systemTarget(printerName: string) {
  return { type: "system" as const, printerName };
}

function bleTarget(deviceId: string) {
  return { type: "bluetooth" as const, mode: "ble" as const, deviceId, profileId: "test" };
}

function createConnection(close: () => Promise<void>): BluetoothBleConnection {
  return { write: () => Promise.resolve(), close };
}

function createBinding(
  printRaw: (options: WinspoolPrintRawOptions) => Promise<{ jobId?: number; bytesWritten: number }>
): WinspoolBinding {
  return {
    listPrinters     : () => Promise.resolve([]),
    getDefaultPrinter: () => Promise.resolve(null),
    printRaw
  };
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function delay(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}
