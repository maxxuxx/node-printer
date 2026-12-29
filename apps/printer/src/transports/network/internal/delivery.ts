import { PrinterError } from "#core";

import type { NetworkSocket } from "../types.js";
import { normalizeNetworkError } from "./errors.js";

/** Keeps errors across write/status await boundaries and waits for the peer's FIN. */
export class NetworkDelivery {
  private failure?: PrinterError;
  private ending = false;
  private finished = false;
  private peerEnded = false;
  private closed = false;
  private timer?: ReturnType<typeof setTimeout>;
  private complete?: (error?: PrinterError) => void;

  constructor(private readonly socket: NetworkSocket, private readonly timeoutMs: number) {
    socket.once("error", this.onError);
    socket.once("end", this.onEnd);
    socket.once("finish", this.onFinish);
    socket.once("close", this.onClose);
  }

  throwIfFailed(): void {
    if (this.failure) throw this.failure;
    if (this.closed || this.socket.destroyed) {
      throw this.closedError("Network connection closed before delivery confirmation");
    }
  }

  finish(): Promise<void> {
    this.throwIfFailed();
    return new Promise((resolve, reject) => {
      this.complete = (error) => {
        this.complete = undefined;
        clearTimeout(this.timer);
        if (error) reject(error);
        else resolve();
      };
      this.timer = setTimeout(() => this.fail(this.closeTimeoutError()), this.timeoutMs);
      this.ending = true;

      try {
        // Local write callbacks/finish only flush into the OS; they do not drain TCP.
        this.socket.end();
        // Discard unsolicited status bytes only after requested status was collected.
        this.socket.resume?.();
      } catch (error) {
        this.onError(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  dispose(): void {
    clearTimeout(this.timer);
    this.socket.off("error", this.onError);
    this.socket.off("end", this.onEnd);
    this.socket.off("finish", this.onFinish);
    this.socket.off("close", this.onClose);
  }

  private readonly onError = (error: Error): void => {
    this.fail(normalizeNetworkError(error, "write"));
  };

  private readonly onEnd = (): void => {
    this.peerEnded = true;
    if (!this.ending) {
      this.fail(this.closedError("Printer ended the connection before receipt submission completed"));
    }
  };

  private readonly onFinish = (): void => {
    this.finished = true;
  };

  private readonly onClose = (hadError?: boolean): void => {
    this.closed = true;
    if (hadError || !this.ending || !this.finished || !this.peerEnded) {
      this.fail(this.closedError("Network connection closed without orderly delivery confirmation"));
    }
    this.complete?.(this.failure);
  };

  private fail(error: PrinterError): void {
    this.failure ??= error;
    this.complete?.(this.failure);
  }

  /** Separates "everything was submitted, only the peer FIN is missing" from a failed write. */
  private closeTimeoutError(): PrinterError {
    const message = `Network connection did not finish closing within ${this.timeoutMs}ms`;

    return this.finished
      ? new PrinterError({ code: "ERR_DELIVERY_UNCONFIRMED", message, retryable: false })
      : this.closedError(message);
  }

  private closedError(message: string): PrinterError {
    return new PrinterError({ code: "ERR_WRITE_TIMEOUT", message, retryable: false });
  }
}
