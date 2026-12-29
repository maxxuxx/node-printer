import type { SerialPortConstructor, SerialPortInfo, SerialPrinterDependencies } from "../types.js";
import { getBundledSerialPortConstructor } from "./bundled-serialport.js";
import { normalizeSerialError } from "./errors.js";

// Serialport binding resolution

export function resolveSerialPortConstructor(
  dependencies: SerialPrinterDependencies = {}
): SerialPortConstructor {
  return dependencies.SerialPort ?? getBundledSerialPortConstructor();
}

export async function listSerialPorts(
  dependencies: SerialPrinterDependencies = {}
): Promise<SerialPortInfo[]> {
  try {
    if (dependencies.listPorts) {
      return await dependencies.listPorts();
    }

    return await resolveSerialPortConstructor(dependencies).list();
  } catch (error) {
    throw normalizeSerialError(error, "list");
  }
}
