import {
  ESC_POS_STATUS_QUERY,
  ESC_POS_STATUS_RESPONSE_BYTES,
  PrinterError,
  createCanceledError,
  decodeEscPosStatus,
  isEscPosStatusByte,
  raceCancel,
  throwIfCanceled,
  type NetworkPrinterTarget,
  type PrintResult
} from "#core";

import type {
  NetworkPrinterDependencies,
  NetworkSocket,
  NormalizedNetworkPrinterTarget
} from "../types.js";
import { normalizeNetworkError } from "./errors.js";
import { NetworkDelivery } from "./delivery.js";
import { getRetryDelayMs, shouldRetry, sleep } from "./retry.js";
import { chunks, createNodeConnection, waitForConnect, writeChunk } from "./socket.js";
import { normalizeNetworkTarget } from "./target.js";

// Transport

export class NetworkPrinterTransport {
  readonly target: NormalizedNetworkPrinterTarget;

  private socket?: NetworkSocket;
  private printQueue: Promise<unknown> = Promise.resolve();
  private readonly createConnection: Required<NetworkPrinterDependencies>["createConnection"];
  private readonly sleep: Required<NetworkPrinterDependencies>["sleep"];

  constructor(target: NetworkPrinterTarget, dependencies: NetworkPrinterDependencies = {}) {
    this.target           = normalizeNetworkTarget(target);
    this.createConnection = dependencies.createConnection ?? createNodeConnection;
    this.sleep            = dependencies.sleep ?? sleep;
  }

  print(data: Uint8Array, signal?: AbortSignal): Promise<PrintResult> {
    const next = this.printQueue.then(() => this.runPrintWithRetry(data, signal));

    this.printQueue = next.catch(() => undefined);

    return next;
  }

  // 상태 질의 바이트를 쓰고 응답 바이트를 모아 반환합니다 (응답 없으면 빈 배열)
  queryStatus(query: Uint8Array, expectedBytes: number): Promise<Uint8Array> {
    const next = this.printQueue.then(() => this.runQueryStatus(query, expectedBytes));

    this.printQueue = next.catch(() => undefined);

    return next;
  }

  async close(): Promise<void> {
    const socket = this.socket;

    this.socket = undefined;

    if (!socket || socket.destroyed) {
      return;
    }

    socket.destroy();
  }

  destroy(error?: Error): void {
    const socket = this.socket;

    this.socket = undefined;

    if (!socket || socket.destroyed) {
      return;
    }

    socket.destroy(error);
  }

  private async runPrintWithRetry(data: Uint8Array, signal?: AbortSignal): Promise<PrintResult> {
    const startedAt = Date.now();
    let attempt     = 0;

    while (true) {
      try {
        throwIfCanceled(signal);

        const result = await this.printOnce(data, signal);

        if (this.target.settleMs > 0) {
          await this.sleep(this.target.settleMs);
        }

        return {
          ok          : true,
          target      : this.target,
          bytesWritten: result.bytesWritten,
          durationMs  : Date.now() - startedAt,
          delivery    : {
            stage      : result.acknowledged ? "acknowledged" : "transmitted",
            confirmedBy: result.acknowledged ? "device-status" : "tcp-write"
          }
        };
      } catch (error) {
        const printerError = normalizeNetworkError(error, "connect");

        if (!shouldRetry(printerError, attempt, this.target.retry)) {
          throw printerError;
        }

        await raceCancel(this.sleep(getRetryDelayMs(this.target.retry, attempt)), signal);
        attempt += 1;
      }
    }
  }

  private async runQueryStatus(query: Uint8Array, expectedBytes: number): Promise<Uint8Array> {
    const socket = await this.open();

    try {
      return await this.collectResponse(socket, query, expectedBytes);
    } finally {
      if (this.socket === socket) {
        this.socket = undefined;
      }

      socket.destroy();
    }
  }

  // data 이벤트로 응답을 모으되, 타임아웃이 나면 그때까지 모인 바이트를 반환합니다
  private collectResponse(
    socket: NetworkSocket,
    query: Uint8Array,
    expectedBytes: number,
    accept: (value: number) => boolean = () => true
  ): Promise<Uint8Array> {
    return new Promise((resolve, reject) => {
      const chunks  : Uint8Array[] = [];
      let received  = 0;
      let settled   = false;

      const onData = (chunk: Uint8Array): void => {
        const accepted = chunk.filter(accept);

        chunks.push(accepted);
        received += accepted.byteLength;

        if (received >= expectedBytes) {
          finish();
        }
      };

      const onError = (error: Error): void => finish(normalizeNetworkError(error, "write"));

      const finish = (error?: Error): void => {
        if (settled) {
          return;
        }

        settled = true;
        clearTimeout(timer);
        socket.off?.("data", onData);
        socket.off("error", onError);

        if (error) {
          reject(error);
          return;
        }

        resolve(concatChunks(chunks));
      };

      const timer = setTimeout(() => finish(), this.target.timeoutMs);

      socket.once("error", onError);
      socket.on?.("data", onData);
      socket.write(query, (error) => {
        if (error) {
          finish(normalizeNetworkError(error, "write"));
        }
      });
    });
  }

  private async printOnce(data: Uint8Array, signal?: AbortSignal): Promise<{
    bytesWritten: number;
    acknowledged: boolean;
  }> {
    let delivery: NetworkDelivery | undefined;
    let activeSocket: NetworkSocket | undefined;
    // 소켓을 닫으면 연결, 쓰기, 상태 대기, 종료 대기가 모두 취소 오류로 끝납니다
    const onAbort = (): void => {
      activeSocket?.destroy(createCanceledError(signal));
    };

    signal?.addEventListener("abort", onAbort, { once: true });

    const socket = await this.open((connectedSocket) => {
      activeSocket = connectedSocket;
      delivery = new NetworkDelivery(connectedSocket, this.target.timeoutMs);
    }).catch((error: unknown) => {
      signal?.removeEventListener("abort", onAbort);
      delivery?.dispose();
      throw error;
    });
    const confirmation = delivery!;
    let written = 0;

    try {
      for (const chunk of chunks(data, this.target.chunkSize)) {
        confirmation.throwIfFailed();
        await writeChunk(socket, chunk, this.target.timeoutMs);
        written += chunk.byteLength;
        confirmation.throwIfFailed();
      }

      let acknowledged = false;

      if (this.target.deliveryMode === "status") {
        const response = await this.collectResponse(
          socket,
          ESC_POS_STATUS_QUERY,
          ESC_POS_STATUS_RESPONSE_BYTES,
          isEscPosStatusByte
        );
        confirmation.throwIfFailed();

        if (response.byteLength < ESC_POS_STATUS_RESPONSE_BYTES) {
          throw new PrinterError({
            code     : "ERR_CONNECTION_TIMEOUT",
            message  : "Network printer did not respond to the ESC/POS status query",
            retryable: false
          });
        }

        assertPrinterReady(response);
        acknowledged = true;
      }

      try {
        await confirmation.finish();
      } catch (error) {
        // 상태 응답은 앞서 보낸 데이터를 모두 읽었다는 뜻이므로 FIN이 없어도 성공으로 봅니다
        if (!acknowledged || !isDeliveryUnconfirmed(error)) {
          throw error;
        }

        socket.destroy();
      }

      return { bytesWritten: written, acknowledged };
    } catch (error) {
      socket.destroy();
      const normalized = normalizeNetworkError(error, "write");

      throw new PrinterError({
        code        : normalized.code,
        message     : normalized.message,
        cause       : normalized.cause,
        retryable   : false,
        partial     : true,
        bytesWritten: written
      });
    } finally {
      signal?.removeEventListener("abort", onAbort);
      confirmation.dispose();
      if (this.socket === socket) {
        this.socket = undefined;
      }
    }
  }

  private async open(observe?: (socket: NetworkSocket) => void): Promise<NetworkSocket> {
    const socket = this.createConnection({
      host: this.target.host,
      port: this.target.port
    });

    // 단계별 listener가 해제된 뒤 프린터가 RST를 보내도 process로 새지 않게 합니다.
    socket.on?.("error", ignoreLateSocketError);
    this.socket = socket;
    observe?.(socket);

    try {
      await waitForConnect(socket, this.target.timeoutMs, this.target);
    } catch (error) {
      if (this.socket === socket) {
        this.socket = undefined;
      }

      socket.destroy();
      throw error;
    }

    return socket;
  }
}

function ignoreLateSocketError(): void {}

function isDeliveryUnconfirmed(error: unknown): boolean {
  return error instanceof PrinterError && error.code === "ERR_DELIVERY_UNCONFIRMED";
}

// 상태 응답에 출력할 수 없는 상태가 있으면 원인을 담아 오류로 전달합니다
function assertPrinterReady(response: Uint8Array): void {
  const status  = decodeEscPosStatus(response);
  const reasons = [
    status.paperOut ? "paper out" : "",
    status.coverOpen ? "cover open" : "",
    status.error ? "device error" : "",
    status.online === false ? "offline" : ""
  ].filter(Boolean);

  if (reasons.length > 0) {
    throw new PrinterError({
      code     : "ERR_PRINTER_NOT_READY",
      message  : `Network printer is not ready: ${reasons.join(", ")}`,
      cause    : status,
      retryable: false
    });
  }
}

// 응답 청크들을 하나의 Uint8Array로 합칩니다
function concatChunks(chunks: Uint8Array[]): Uint8Array {
  const total  = chunks.reduce((size, chunk) => size + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset    = 0;

  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return result;
}
