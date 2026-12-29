import {
  PrinterError,
  raceCancel,
  throwIfCanceled,
  type BluetoothBlePrinterTarget,
  type PrintResult
} from "#core";

import type { BluetoothBleAdapter, BluetoothBleConnection } from "../types.js";
import { bluetoothChunks } from "./chunks.js";
import { normalizeBluetoothError } from "./errors.js";

const DEFAULT_TIMEOUT_MS = 10_000;

export async function printBluetoothBle(
  target: BluetoothBlePrinterTarget,
  data: Uint8Array,
  adapter?: BluetoothBleAdapter,
  signal?: AbortSignal
): Promise<PrintResult> {
  if (!adapter) {
    throw new PrinterError({
      code   : "ERR_UNSUPPORTED_PLATFORM",
      message: "Direct Bluetooth LE printing requires a BluetoothBleAdapter"
    });
  }

  const startedAt  = Date.now();
  const timeoutMs  = target.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const connection = await connect(adapter, target, timeoutMs, signal);
  let written      = 0;
  let operation    : "write" | "drain" = "write";

  try {
    for (const chunk of bluetoothChunks(data, target.chunkSize, connection.maxWriteSize)) {
      throwIfCanceled(signal, { partial: written > 0 });
      await raceCancel(
        withTimeout(connection.write(chunk), timeoutMs, "write"),
        signal,
        { partial: true }
      );
      written += chunk.byteLength;

      if ((target.interChunkMs ?? 0) > 0) {
        await raceCancel(sleep(target.interChunkMs as number), signal, { partial: true });
      }
    }

    if (connection.drain) {
      operation = "drain";
      await raceCancel(
        withTimeout(connection.drain(), timeoutMs, "drain"),
        signal,
        { partial: true }
      );
    }

    return {
      ok          : true,
      target,
      bytesWritten: written,
      durationMs  : Date.now() - startedAt,
      delivery    : {
        stage      : "transmitted",
        confirmedBy: "bluetooth-write"
      }
    };
  } catch (error) {
    throw normalizeBluetoothError(error, operation, written);
  } finally {
    await closeConnection(connection, timeoutMs);
  }
}

async function connect(
  adapter: BluetoothBleAdapter,
  target: BluetoothBlePrinterTarget,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<BluetoothBleConnection> {
  let abandoned = false;

  try {
    throwIfCanceled(signal);

    const pending = adapter.connect(target);

    // 시간 초과나 취소 뒤에 늦게 열린 연결을 정리합니다
    void pending.then(
      (connection) => abandoned ? closeConnection(connection, timeoutMs) : undefined,
      () => undefined
    );

    return await raceCancel(withTimeout(pending, timeoutMs, "connect"), signal);
  } catch (error) {
    abandoned = true;
    throw normalizeBluetoothError(error, "connect");
  }
}

// 닫기가 끝나지 않아도 다음 출력이 막히지 않게 기다리는 시간을 제한합니다
async function closeConnection(connection: BluetoothBleConnection, timeoutMs: number): Promise<void> {
  try {
    await withTimeout(connection.close(), timeoutMs, "close");
  } catch {
    // 출력 결과는 이미 정해졌으므로 닫기 실패는 무시합니다
  }
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, operation: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new PrinterError({
      code     : operation === "connect" ? "ERR_CONNECTION_TIMEOUT" : "ERR_WRITE_TIMEOUT",
      message  : `Bluetooth ${operation} timed out after ${timeoutMs}ms`,
      retryable: operation === "connect"
    })), timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

function sleep(delayMs: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, delayMs));
}
