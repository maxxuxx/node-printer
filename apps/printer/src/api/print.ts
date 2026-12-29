import {
  PrinterError,
  createCanceledError,
  enqueuePrinterOperation,
  throwIfCanceled,
  type BluetoothPrinterTarget,
  type CupsPrinterTarget,
  type NetworkPrinterTarget,
  type PrinterTarget,
  type PrintResult,
  type SerialPrinterTarget,
  type SystemPrinterTarget,
  type WinspoolPrinterTarget
} from "#core";

import type { PrintOptions } from "./types.js";

// Print dispatch

export async function print(
  target: PrinterTarget,
  data: Uint8Array,
  options: PrintOptions = {}
): Promise<PrintResult> {
  const { signal } = options;
  let started      = false;

  throwIfCanceled(signal);

  const operation = enqueuePrinterOperation(target, async () => {
    // 대기 중 취소된 작업은 차례가 와도 프린터로 보내지 않습니다
    throwIfCanceled(signal);
    started = true;

    return printTarget(target, data, options);
  });

  if (!signal) {
    return operation;
  }

  return new Promise((resolve, reject) => {
    // 전송이 시작된 뒤의 취소는 각 transport가 처리하고 결과를 알려줍니다
    const onAbort = (): void => {
      if (!started) {
        reject(createCanceledError(signal));
      }
    };

    signal.addEventListener("abort", onAbort, { once: true });
    operation
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

async function printTarget(
  target: PrinterTarget,
  data: Uint8Array,
  options: PrintOptions
): Promise<PrintResult> {
  const targetType = target?.type;

  switch (targetType) {
    case "serial": {
      const { printSerial } = await import("#serial");

      return printSerial(target as SerialPrinterTarget, data, options.serial, options.signal);
    }

    case "network": {
      const { createNetworkPrinter } = await import("#network");
      const printer                  = createNetworkPrinter(
        target as NetworkPrinterTarget,
        options.network
      );

      try {
        return await printer.print(data, options.signal);
      } finally {
        await printer.close();
      }
    }

    case "cups": {
      const { printRaw } = await import("#cups");

      return printRaw(target as CupsPrinterTarget, data, options.cups, options.signal);
    }

    case "winspool": {
      if (process.platform !== "win32") {
        throw new PrinterError({
          code   : "ERR_UNSUPPORTED_PLATFORM",
          message: "Winspool printing is only supported on Windows"
        });
      }

      const { createWinspoolPrinter } = await import("#winspool");

      return createWinspoolPrinter(
        target as WinspoolPrinterTarget,
        options.winspool
      ).print(data, options.signal);
    }

    case "system": {
      const { printSystem } = await import("#system");

      return printSystem(target as SystemPrinterTarget, data, options.system, options.signal);
    }

    case "bluetooth": {
      const { printBluetooth } = await import("#bluetooth");

      return printBluetooth(target as BluetoothPrinterTarget, data, options.bluetooth, options.signal);
    }

    default:
      throw new PrinterError({
        code   : "ERR_INVALID_TARGET",
        message: "Printer target type is invalid"
      });
  }
}
