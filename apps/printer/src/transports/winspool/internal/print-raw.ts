import { PrinterError, createCanceledError, throwIfCanceled } from "#core";

import { resolveWinspoolBinding } from "../binding.js";
import type {
  WinspoolBinding,
  WinspoolPrintControl,
  WinspoolPrintRawOptions
} from "../types.js";
import { CANCEL_GRACE_MS, DEFAULT_DOCUMENT_NAME, DEFAULT_TIMEOUT_MS } from "./defaults.js";
import { callWinspool } from "./errors.js";
import { validatePrintRawOptions } from "./validation.js";

// Raw printing

export async function printRaw(
  options: WinspoolPrintRawOptions,
  binding?: WinspoolBinding,
  control: WinspoolPrintControl = {}
): Promise<{
  ok          : true;
  printerName : string;
  jobId      ?: number;
  bytesWritten: number;
}> {
  validatePrintRawOptions(options);
  throwIfCanceled(control.signal);
  const resolvedBinding = resolveWinspoolBinding(binding);

  const result = await runStoppablePrint(resolvedBinding, {
    ...options,
    documentName: options.documentName ?? DEFAULT_DOCUMENT_NAME
  }, control);

  return {
    ok          : true,
    printerName : options.printerName,
    jobId       : result.jobId,
    bytesWritten: result.bytesWritten
  };
}

// Timeout and cancellation

type NativePrintResult = Awaited<ReturnType<WinspoolBinding["printRaw"]>>;
type NativeOutcome = { result: NativePrintResult } | { error: unknown };

// 실행 중인 Win32 호출은 중단할 수 없으므로 취소 플래그를 켜고 worker가 정리할 시간을 잠시 줍니다
async function runStoppablePrint(
  binding: WinspoolBinding,
  options: WinspoolPrintRawOptions,
  control: WinspoolPrintControl
): Promise<NativePrintResult> {
  const cancelFlag = new Int32Array(1);
  const outcome: Promise<NativeOutcome> = callWinspool(
    () => binding.printRaw({ ...options, cancelFlag }),
    { printing: true }
  ).then((result) => ({ result }), (error: unknown) => ({ error }));

  let settled = await waitForOutcome(outcome, control.timeoutMs ?? DEFAULT_TIMEOUT_MS, control.signal);

  if (settled) {
    return unwrapOutcome(settled);
  }

  Atomics.store(cancelFlag, 0, 1);
  settled = await waitForOutcome(outcome, CANCEL_GRACE_MS);

  // 취소보다 먼저 등록이 끝난 작업은 그대로 출력되므로 성공으로 알립니다
  if (settled && "result" in settled) {
    return settled.result;
  }

  const cause   = settled?.error;
  const partial = cause instanceof PrinterError ? cause.partial : true;

  if (control.signal?.aborted) {
    throw createCanceledError(control.signal, { partial });
  }

  throw new PrinterError({
    code   : "ERR_WRITE_TIMEOUT",
    message: `Winspool print timed out after ${control.timeoutMs ?? DEFAULT_TIMEOUT_MS}ms`,
    cause,
    partial
  });
}

// 시간 초과나 취소가 먼저 오면 undefined를 반환합니다
function waitForOutcome(
  outcome: Promise<NativeOutcome>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<NativeOutcome | undefined> {
  return new Promise((resolve) => {
    const finish = (value?: NativeOutcome): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => finish();
    const timer   = setTimeout(finish, timeoutMs);

    signal?.addEventListener("abort", onAbort, { once: true });
    void outcome.then(finish);
  });
}

function unwrapOutcome(outcome: NativeOutcome): NativePrintResult {
  if ("error" in outcome) {
    throw outcome.error;
  }

  return outcome.result;
}
