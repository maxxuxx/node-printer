import { PRINTER_ERROR_CODES, PrinterError, type PrinterErrorCode } from "#core";

// 데이터를 쓰기 전 단계라 다시 출력해도 중복되지 않는 native 작업입니다
const PRE_WRITE_OPERATIONS = ["OpenPrinterW", "StartDocPrinterW", "StartPagePrinter"];
const PRE_WRITE_CODES      = ["ERR_INVALID_TARGET", "ERR_PRINTER_NOT_FOUND", "ERR_UNSUPPORTED_PLATFORM"];

// Error normalization

// native binding 오류의 code를 유지한 채 PrinterError로 바꾸고 원본은 cause에 보관합니다
export async function callWinspool<T>(
  run: () => Promise<T>,
  options: { printing?: boolean } = {}
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PrinterError) {
      throw error;
    }

    throw new PrinterError({
      code   : getPrinterErrorCode(error),
      message: error instanceof Error ? error.message : `Winspool operation failed: ${String(error)}`,
      cause  : error,
      partial: options.printing === true && mayHavePrinted(error)
    });
  }
}

function getPrinterErrorCode(error: unknown): PrinterErrorCode {
  const code = getStringProperty(error, "code");

  return PRINTER_ERROR_CODES.find((item) => item === code) ?? "ERR_WINSPOOL_FAILED";
}

function mayHavePrinted(error: unknown): boolean {
  // native가 취소를 처리하면 실제로 쓴 byte 수를 알려줍니다
  if (getStringProperty(error, "code") === "ERR_PRINT_CANCELED") {
    return (error as { bytesWritten?: number }).bytesWritten !== 0;
  }

  return !failedBeforeWrite(error);
}

function failedBeforeWrite(error: unknown): boolean {
  return PRE_WRITE_OPERATIONS.includes(getStringProperty(error, "operation") ?? "")
    || PRE_WRITE_CODES.includes(getStringProperty(error, "code") ?? "");
}

function getStringProperty(error: unknown, name: "code" | "operation"): string | undefined {
  const value: unknown = error && typeof error === "object"
    ? (error as Record<string, unknown>)[name]
    : undefined;

  return typeof value === "string" ? value : undefined;
}
