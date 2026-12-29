import { PrinterError } from "./errors.js";

// Print cancellation

export interface CancelProgress {
  partial      : boolean;
  bytesWritten?: number;
}

export function createCanceledError(
  signal: AbortSignal | undefined,
  progress: CancelProgress = { partial: false }
): PrinterError {
  return new PrinterError({
    code   : "ERR_PRINT_CANCELED",
    message: "Print was canceled",
    cause  : signal?.reason,
    ...progress
  });
}

export function throwIfCanceled(signal: AbortSignal | undefined, progress?: CancelProgress): void {
  if (signal?.aborted) {
    throw createCanceledError(signal, progress);
  }
}

// 작업이 끝나기 전에 취소되면 바로 거부합니다 (작업 자체를 멈추는 것은 호출자의 몫입니다)
export function raceCancel<T>(
  operation: Promise<T>,
  signal: AbortSignal | undefined,
  progress?: CancelProgress
): Promise<T> {
  if (!signal) {
    return operation;
  }

  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(createCanceledError(signal, progress));

    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}
