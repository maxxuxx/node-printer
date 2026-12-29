import { resolveWinspoolBinding } from "../binding.js";
import type { WinspoolBinding, WinspoolPrintRawOptions } from "../types.js";
import { DEFAULT_DOCUMENT_NAME } from "./defaults.js";
import { callWinspool } from "./errors.js";
import { validatePrintRawOptions } from "./validation.js";

// Raw printing

export async function printRaw(
  options: WinspoolPrintRawOptions,
  binding?: WinspoolBinding
): Promise<{
  ok          : true;
  printerName : string;
  jobId      ?: number;
  bytesWritten: number;
}> {
  validatePrintRawOptions(options);
  const resolvedBinding = resolveWinspoolBinding(binding);

  const result = await callWinspool(() => resolvedBinding.printRaw({
    ...options,
    documentName: options.documentName ?? DEFAULT_DOCUMENT_NAME
  }), { printing: true });

  return {
    ok          : true,
    printerName : options.printerName,
    jobId       : result.jobId,
    bytesWritten: result.bytesWritten
  };
}
