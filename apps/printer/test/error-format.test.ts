import { describe, expect, it } from "vitest";

import {
  closePrinter,
  createReceipt,
  getPaperInfo,
  getStatus,
  isPrinterError,
  listPrinters,
  print,
  type BluetoothBleAdapter,
  type PrinterTarget,
  type WinspoolBinding
} from "../src/index.js";

const data      = Uint8Array.from([1, 2, 3, 4]);
const system    = { type: "system", printerName: "POS" } as const;
const ble       = { type: "bluetooth", mode: "ble", deviceId: "d", profileId: "p", chunkSize: 2 } as const;

describe("printer error format", () => {
  it.each([
    undefined,
    {},
    { type: "network" },
    { type: "serial" },
    { type: "system" },
    { type: "bluetooth", mode: "spp" }
  ])("rejects invalid print target %j with PrinterError", async (target) => {
    await expectPrinterError(print(target as PrinterTarget, data), { code: "ERR_INVALID_TARGET" });
  });

  it("rejects a missing target in the other target APIs", async () => {
    const target = undefined as unknown as PrinterTarget;

    await expectPrinterError(getStatus(target), { code: "ERR_INVALID_TARGET" });
    await expectPrinterError(getPaperInfo(target), { code: "ERR_INVALID_TARGET" });
    await expectPrinterError(closePrinter(target), { code: "ERR_INVALID_TARGET" });
  });

  // native 오류의 code와 원본 정보는 유지하고, 쓰기 이후 실패만 partial로 표시합니다
  it.each([
    ["ERR_PRINTER_NOT_FOUND", "OpenPrinterW", false],
    ["ERR_WINSPOOL_FAILED", "StartDocPrinterW", false],
    ["ERR_WINSPOOL_FAILED", "WritePrinter", true],
    ["ERR_WINSPOOL_FAILED", "ClosePrinter", true]
  ])("wraps native winspool %s from %s", async (code, operation, partial) => {
    const native = Object.assign(new Error("native failure"), { code, operation, win32Code: 5 });
    const winspool = createBinding({ printRaw: () => Promise.reject(native) });

    await expectPrinterError(
      print(system, data, { system: { platform: "win32", winspool } }),
      { code, message: "native failure", partial, cause: native }
    );
  });

  it("wraps native winspool query errors", async () => {
    const fail     = () => Promise.reject(new Error("native failure"));
    const options  = { system: { platform: "win32" as const, winspool: createBinding({
      listPrinters          : fail,
      getPrinterCapabilities: fail
    }) } };

    await expectPrinterError(listPrinters("system", options), { code: "ERR_WINSPOOL_FAILED", partial: false });
    await expectPrinterError(getStatus(system, options), { code: "ERR_WINSPOOL_FAILED" });
    await expectPrinterError(getPaperInfo(system, options), { code: "ERR_WINSPOOL_FAILED" });
  });

  it("wraps BLE adapter errors and reports partial writes", async () => {
    const cause  = new Error("gatt failure");
    let   writes = 0;
    const adapter: BluetoothBleAdapter = {
      connect  : () => Promise.resolve({
        write: () => (writes += 1) === 2 ? Promise.reject(cause) : Promise.resolve(),
        close: () => Promise.resolve()
      }),
      getStatus: () => Promise.reject(cause)
    };

    await expectPrinterError(print(ble, data, { bluetooth: { ble: adapter } }), {
      code: "ERR_WRITE_TIMEOUT", partial: true, retryable: false, bytesWritten: 2, cause
    });
    await expectPrinterError(getStatus(ble, { bluetooth: { ble: adapter } }), { cause });
    await expectPrinterError(
      print(ble, data, { bluetooth: { ble: { connect: () => Promise.reject(cause) } } }),
      { code: "ERR_CONNECTION_REFUSED", partial: false, retryable: true, cause }
    );
  });

  it("wraps serial discovery errors", async () => {
    const cause = new Error("udevadm missing");

    await expectPrinterError(
      listPrinters("serial", { serial: { listPorts: () => Promise.reject(cause) } }),
      { code: "ERR_SERIAL_OPEN_FAILED", message: "Serial list failed: udevadm missing", cause }
    );
  });

  it("wraps serial constructor errors", async () => {
    class BrokenSerialPort {
      static list() { return Promise.resolve([]); }
      constructor() { throw new TypeError("bad baudRate"); }
    }

    await expectPrinterError(
      print({ type: "serial", path: "COM_BROKEN" }, data, { serial: { SerialPort: BrokenSerialPort as never } }),
      { code: "ERR_SERIAL_OPEN_FAILED", message: "Serial open failed: bad baudRate" }
    );
  });

  it("rejects unsupported receipt encodings with PrinterError", () => {
    let error: unknown;

    try {
      createReceipt({ encoding: "unknown" as never }).text("A");
    } catch (caught) {
      error = caught;
    }

    expect(isPrinterError(error)).toBe(true);
    expect(error).toMatchObject({ code: "ERR_ENCODING_FAILED" });
  });
});

// Test helpers

async function expectPrinterError(promise: Promise<unknown>, expected: object): Promise<void> {
  const error: unknown = await promise.then(() => undefined, (caught: unknown) => caught);

  expect(isPrinterError(error)).toBe(true);
  expect(error).toMatchObject(expected);
}

function createBinding(overrides: Partial<WinspoolBinding>): WinspoolBinding {
  return {
    listPrinters     : () => Promise.resolve([]),
    getDefaultPrinter: () => Promise.resolve(null),
    printRaw         : () => Promise.resolve({ bytesWritten: 0 }),
    ...overrides
  };
}
