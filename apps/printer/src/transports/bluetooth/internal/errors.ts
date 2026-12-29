import { PrinterError } from "#core";

export type BluetoothOperation = "discovery" | "connect" | "status" | "write" | "drain";

// Error normalization

// BLE adapter가 던진 오류를 PrinterError로 바꿉니다 (bytesWritten이 있으면 전송 중 오류입니다)
export function normalizeBluetoothError(
  error: unknown,
  operation: BluetoothOperation,
  bytesWritten?: number
): PrinterError {
  const printing = bytesWritten !== undefined;

  if (error instanceof PrinterError) {
    return printing
      ? new PrinterError({
          code     : error.code,
          message  : error.message,
          cause    : error.cause,
          retryable: false,
          // 첫 쓰기 전에 취소된 경우만 전송 전으로 봅니다
          partial  : error.code !== "ERR_PRINT_CANCELED" || error.partial,
          bytesWritten
        })
      : error;
  }

  const causeMessage = error instanceof Error ? error.message : String(error);

  return new PrinterError({
    code     : printing ? "ERR_WRITE_TIMEOUT" : "ERR_CONNECTION_REFUSED",
    message  : `Bluetooth ${operation} failed: ${causeMessage}`,
    cause    : error,
    retryable: !printing,
    partial  : printing,
    bytesWritten
  });
}
