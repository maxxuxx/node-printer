import {
  PrinterError,
  raceCancel,
  throwIfCanceled,
  type CupsPrinterTarget,
  type PrintResult
} from "#core";

import type { CupsCommandResult, CupsPrinterDependencies } from "../types.js";
import { resolveCupsDependencies } from "./dependencies.js";
import { assertSupportedPlatform } from "./platform.js";
import { getPrintArgs } from "./print-args.js";
import { runCupsCommand } from "./runner.js";
import { type NormalizedCupsPrinterTarget, normalizeCupsTarget } from "./target.js";

// Transport

export class CupsPrinterTransport {
  readonly target: NormalizedCupsPrinterTarget;

  private readonly dependencies: Required<CupsPrinterDependencies>;

  constructor(target: CupsPrinterTarget, dependencies: CupsPrinterDependencies = {}) {
    this.target       = normalizeCupsTarget(target);
    this.dependencies = resolveCupsDependencies(dependencies);
  }

  async print(data: Uint8Array, signal?: AbortSignal): Promise<PrintResult> {
    const startedAt = Date.now();

    assertSupportedPlatform(this.dependencies.platform);
    throwIfCanceled(signal);

    const result = await raceCancel(this.submit(data, signal), signal, { partial: true });

    return {
      ok          : true,
      target      : this.target,
      jobId       : parseJobId(result.stdout),
      bytesWritten: data.byteLength,
      durationMs  : Date.now() - startedAt,
      delivery    : {
        stage      : "spooled",
        confirmedBy: "cups-job"
      }
    };
  }

  private async submit(data: Uint8Array, signal?: AbortSignal): Promise<CupsCommandResult> {
    try {
      return await runCupsCommand(
        this.dependencies.runner,
        {
          command  : this.dependencies.printCommand,
          args     : getPrintArgs(this.dependencies.printCommand, this.target),
          input    : data,
          timeoutMs: this.target.timeoutMs,
          ...(signal ? { signal } : {})
        },
        this.dependencies.printCommand
      );
    } catch (error) {
      // 시간 초과 직전에 작업이 등록됐을 수 있어 재시도하면 중복 출력될 수 있습니다
      if (error instanceof PrinterError && isTimedOut(error.cause)) {
        throw new PrinterError({
          code     : error.code,
          message  : error.message,
          cause    : error.cause,
          retryable: false,
          partial  : true
        });
      }

      throw error;
    }
  }
}

function isTimedOut(cause: unknown): boolean {
  return Boolean(cause && typeof cause === "object" && "timedOut" in cause && cause.timedOut);
}

function parseJobId(stdout: string): string | undefined {
  const match = /request id is\s+([^\s]+)/i.exec(stdout);

  return match?.[1];
}
