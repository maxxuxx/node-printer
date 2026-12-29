import { PrinterError, raceCancel, throwIfCanceled } from "#core";

import type { SerialPortConnection, SerialPortConstructor } from "../types.js";
import { callbackToPromise, withSerialTimeout } from "./async.js";
import { serialChunks } from "./chunks.js";
import { normalizeSerialError } from "./errors.js";
import {
  type NormalizedSerialPrinterTarget,
  toSerialOpenOptions
} from "./target.js";

export class SerialSession {
  private port?: SerialPortConnection;

  constructor(
    public target: NormalizedSerialPrinterTarget,
    private readonly SerialPort: SerialPortConstructor
  ) {}

  matches(target: NormalizedSerialPrinterTarget, SerialPort: SerialPortConstructor): boolean {
    return this.SerialPort === SerialPort && getOpenSignature(this.target) === getOpenSignature(target);
  }

  async write(data: Uint8Array, signal?: AbortSignal): Promise<number> {
    const port = await this.open();
    let written = 0;

    for (const chunk of serialChunks(data, this.target.chunkSize)) {
      throwIfCanceled(signal, { partial: written > 0, bytesWritten: written });

      try {
        await raceCancel(withSerialTimeout(
          callbackToPromise((done) => port.write(chunk, done)),
          this.target.timeoutMs,
          "write"
        ), signal);
      } catch (error) {
        const normalized = normalizeSerialError(error, "write");
        throw new PrinterError({
          code        : normalized.code,
          message     : normalized.message,
          cause       : normalized.cause,
          retryable   : false,
          partial     : true,
          bytesWritten: written
        });
      }

      written += chunk.byteLength;
    }

    try {
      await raceCancel(withSerialTimeout(
        callbackToPromise((done) => port.drain(done)),
        this.target.timeoutMs,
        "drain"
      ), signal);
    } catch (error) {
      const normalized = normalizeSerialError(error, "drain");

      throw new PrinterError({
        code        : normalized.code,
        message     : normalized.message,
        cause       : normalized.cause,
        retryable   : false,
        partial     : true,
        bytesWritten: written
      });
    }

    return written;
  }

  async queryStatus(query: Uint8Array, expectedBytes: number): Promise<Uint8Array> {
    const port = await this.open();

    return new Promise((resolve, reject) => {
      const chunks: Uint8Array[] = [];
      let received = 0;
      let settled  = false;

      const onData = (chunk: Uint8Array): void => {
        chunks.push(chunk);
        received += chunk.byteLength;

        if (received >= expectedBytes) {
          finish();
        }
      };

      const onError = (error: Error): void => finish(error);

      const finish = (error?: Error | null): void => {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);
        port.off?.("data", onData);
        port.off?.("error", onError);

        if (error) {
          reject(normalizeSerialError(error, "read"));
          return;
        }

        resolve(concatChunks(chunks));
      };
      const timer = setTimeout(() => finish(), this.target.timeoutMs);

      port.on?.("error", onError);
      port.on?.("data", onData);
      port.write(query, (error) => {
        if (error) {
          finish(error);
        }
      });
    });
  }

  async close(): Promise<void> {
    const port = this.port;

    if (!port || port.isOpen === false) {
      this.port = undefined;
      return;
    }

    try {
      await withSerialTimeout(
        callbackToPromise((done) => port.close(done)),
        this.target.timeoutMs,
        "close"
      );
    } catch (error) {
      throw normalizeSerialError(error, "close");
    }

    this.port = undefined;
  }

  private createPort(): SerialPortConnection {
    try {
      return new this.SerialPort(toSerialOpenOptions(this.target));
    } catch (error) {
      throw normalizeSerialError(error, "open");
    }
  }

  private async open(): Promise<SerialPortConnection> {
    if (this.port?.isOpen) {
      return this.port;
    }

    const port = this.createPort();
    let abandoned = false;

    // open callback이 timeout 이후에 도착하면 늦게 열린 포트를 정리합니다.
    port.on?.("error", () => {});

    try {
      await withSerialTimeout(
        callbackToPromise((done) => port.open((error) => {
          if (abandoned && !error && port.isOpen) {
            port.close(() => {});
          }

          done(error);
        })),
        this.target.timeoutMs,
        "open"
      );
    } catch (error) {
      abandoned = true;

      if (port.isOpen) {
        await withSerialTimeout(
          callbackToPromise((done) => port.close(done)),
          this.target.timeoutMs,
          "close"
        ).catch(() => undefined);
      }

      throw normalizeSerialError(error, "open");
    }

    this.port = port;
    return port;
  }
}

function getOpenSignature(target: NormalizedSerialPrinterTarget): string {
  return JSON.stringify({
    open: toSerialOpenOptions(target)
  });
}

function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0));
  let offset   = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
}
