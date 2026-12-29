import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { PrinterError } from "#core";
import type {
  BluetoothBlePrinterTarget,
  BluetoothSppPrinterTarget,
  BluetoothSystemPrinterTarget,
  CupsPrinterTarget,
  NetworkPrinterTarget,
  PrinterTarget,
  RetryOptions,
  SerialPrinterTarget,
  SystemPrinterTarget,
  WinspoolPrinterTarget
} from "#core";
import type { ReceiptEncoding } from "#core";

// Settings types

export type SavedPrinterType = "usb" | "system" | "serial" | "network" | "bluetooth";

export interface PrinterSettingsConfig {
  filePath: string;
}

export interface ReceiptProfile {
  encoding: ReceiptEncoding;
  columns: number;
}

export interface SavedPrinter {
  id: string;
  name: string;
  type: SavedPrinterType;
  target: PrinterTarget;
  receipt: ReceiptProfile;
}

export type SavePrinterInput =
  | SaveUsbPrinterInput
  | SaveSystemPrinterInput
  | SaveSerialPrinterInput
  | SaveNetworkPrinterInput
  | SaveBluetoothPrinterInput;

export interface SaveUsbPrinterInput {
  name: string;
  type: "usb";
  printerName: string;
  documentName?: string;
  receipt: ReceiptProfile;
}

export interface SaveSerialPrinterInput extends Omit<SerialPrinterTarget, "type"> {
  name: string;
  type: "serial";
  receipt: ReceiptProfile;
}

export interface SaveNetworkPrinterInput extends Omit<NetworkPrinterTarget, "type"> {
  name: string;
  type: "network";
  receipt: ReceiptProfile;
}

export interface SaveSystemPrinterInput extends Omit<SystemPrinterTarget, "type"> {
  name: string;
  type: "system";
  receipt: ReceiptProfile;
}

type SavePrinterFields = {
  name: string;
  type: "bluetooth";
  receipt: ReceiptProfile;
};

export type SaveBluetoothPrinterInput = SavePrinterFields & (
  | Omit<BluetoothSppPrinterTarget, "type">
  | Omit<BluetoothSystemPrinterTarget, "type">
  | Omit<BluetoothBlePrinterTarget, "type">
);

interface PrinterSettingsFile {
  printers: SavedPrinter[];
}

// Settings lifecycle

let settingsFilePath: string | undefined;

export function configurePrinterSettings(config: PrinterSettingsConfig): void {
  if (!config.filePath) {
    throwInvalidSettings("Printer settings filePath is required");
  }

  settingsFilePath = config.filePath;
}

// Saved printers

export function savePrinter(input: SavePrinterInput): Promise<SavedPrinter> {
  return enqueueSettingsOperation(async () => {
    const settings = await readSettingsFile();
    const saved    = createSavedPrinter(randomUUID(), input);

    settings.printers.push(saved);
    await writeSettingsFile(settings);

    return saved;
  });
}

export function updatePrinter(id: string, input: SavePrinterInput): Promise<SavedPrinter> {
  return enqueueSettingsOperation(async () => {
    const settings     = await readSettingsFile();
    const printerIndex = settings.printers.findIndex((printer) => printer.id === id);

    if (printerIndex === -1) {
      throw new PrinterError({
        code   : "ERR_PRINTER_NOT_FOUND",
        message: `Saved printer was not found: ${id}`
      });
    }

    const saved = createSavedPrinter(id, input);

    settings.printers[printerIndex] = saved;
    await writeSettingsFile(settings);

    return saved;
  });
}

export async function listSavedPrinters(): Promise<SavedPrinter[]> {
  return (await enqueueSettingsOperation(readSettingsFile)).printers;
}

export async function getSavedPrinter(id: string): Promise<SavedPrinter | undefined> {
  return (await listSavedPrinters()).find((printer) => printer.id === id);
}

export function removeSavedPrinter(id: string): Promise<void> {
  return enqueueSettingsOperation(async () => {
    const settings = await readSettingsFile();

    settings.printers = settings.printers.filter((printer) => printer.id !== id);
    await writeSettingsFile(settings);
  });
}

export function clearSavedPrinters(): Promise<void> {
  return enqueueSettingsOperation(() => writeSettingsFile({ printers: [] }));
}

// Settings queue

let settingsQueue: Promise<unknown> = Promise.resolve();

// 읽기와 쓰기를 순서대로 실행해 동시 저장으로 설정이 사라지거나 쓰는 중인 파일을 읽지 않게 합니다
function enqueueSettingsOperation<T>(run: () => Promise<T>): Promise<T> {
  const operation = settingsQueue.then(run);

  settingsQueue = operation.catch(() => undefined);

  return operation;
}

// File storage

async function readSettingsFile(): Promise<PrinterSettingsFile> {
  const filePath = getSettingsFilePath();

  try {
    const file = JSON.parse(await readFile(filePath, "utf8")) as Partial<PrinterSettingsFile>;

    return {
      printers: Array.isArray(file.printers) ? file.printers : []
    };
  } catch (error) {
    if (isFileNotFound(error)) {
      return { printers: [] };
    }

    throw createSettingsFileError("read", filePath, error);
  }
}

async function writeSettingsFile(settings: PrinterSettingsFile): Promise<void> {
  const filePath = getSettingsFilePath();

  try {
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  } catch (error) {
    throw createSettingsFileError("written", filePath, error);
  }
}

function createSettingsFileError(
  operation: "read" | "written",
  filePath: string,
  cause: unknown
): PrinterError {
  return new PrinterError({
    code   : "ERR_PRINTER_SETTINGS_FILE_FAILED",
    message: `Printer settings file could not be ${operation}: ${filePath}`,
    cause
  });
}

function getSettingsFilePath(): string {
  return settingsFilePath ?? join(homedir(), ".node-printer", "printers.json");
}

// Input conversion

function createSavedPrinter(id: string, input: SavePrinterInput): SavedPrinter {
  return {
    id,
    name   : normalizeName(input.name),
    type   : input.type,
    target : createSavedPrinterTarget(input),
    receipt: normalizeReceiptProfile(input.receipt)
  };
}

function createSavedPrinterTarget(input: SavePrinterInput): PrinterTarget {
  switch (input.type) {
    case "usb":
      return createUsbTarget(input);

    case "system":
      return createSystemTarget(input);

    case "serial":
      return createSerialTarget(input);

    case "network":
      return createNetworkTarget(input);

    case "bluetooth":
      return createBluetoothTarget(input);
  }
}

function createSystemTarget(input: SaveSystemPrinterInput): SystemPrinterTarget {
  const { name, type, receipt, printerName, ...options } = input;

  void name;
  void type;
  void receipt;

  return {
    type: "system",
    printerName: normalizeText(printerName, "System printerName"),
    ...options
  };
}

function createBluetoothTarget(input: SaveBluetoothPrinterInput): PrinterTarget {
  const { name, receipt, ...target } = input;

  void name;
  void receipt;

  return target as PrinterTarget;
}

function createUsbTarget(input: SaveUsbPrinterInput): CupsPrinterTarget | WinspoolPrinterTarget {
  const printerName  = normalizeText(input.printerName, "USB printerName");
  const documentName = input.documentName;

  if (process.platform === "win32") {
    return {
      type: "winspool",
      printerName,
      ...(documentName === undefined ? {} : { documentName })
    };
  }

  if (process.platform === "darwin" || process.platform === "linux") {
    return {
      type: "cups",
      printerName,
      ...(documentName === undefined ? {} : { documentName })
    };
  }

  throw new PrinterError({
    code   : "ERR_UNSUPPORTED_PLATFORM",
    message: `USB printer settings are not supported on ${process.platform}`
  });
}

function createSerialTarget(input: SaveSerialPrinterInput): SerialPrinterTarget {
  const { name, type, receipt, path, ...options } = input;

  void name;
  void type;
  void receipt;

  return {
    type: "serial",
    path: normalizeText(path, "Serial path"),
    ...options
  };
}

function createNetworkTarget(input: SaveNetworkPrinterInput): NetworkPrinterTarget {
  const { name, type, receipt, host, retry, ...options } = input;

  void name;
  void type;
  void receipt;

  return {
    type: "network",
    host: normalizeText(host, "Network host"),
    ...(retry === undefined ? {} : { retry: normalizeRetry(retry) }),
    ...options
  };
}

// Validation

function normalizeName(value: string): string {
  return normalizeText(value, "Printer name");
}

function normalizeReceiptProfile(receipt: ReceiptProfile): ReceiptProfile {
  if (!receipt) {
    throwInvalidSettings("Receipt profile is required");
  }

  if (!receipt.encoding) {
    throwInvalidSettings("Receipt encoding is required");
  }

  if (
    !Number.isInteger(receipt.columns) ||
    receipt.columns < 1 ||
    receipt.columns > 255
  ) {
    throwInvalidSettings("Receipt columns must be an integer between 1 and 255");
  }

  return {
    encoding: receipt.encoding,
    columns : receipt.columns
  };
}

function normalizeText(value: string, name: string): string {
  const text = typeof value === "string" ? value.trim() : "";

  if (!text) {
    throwInvalidSettings(`${name} is required`);
  }

  return text;
}

function normalizeRetry(retry: RetryOptions): RetryOptions {
  return {
    retries    : retry.retries,
    minDelayMs : retry.minDelayMs,
    maxDelayMs : retry.maxDelayMs,
    factor     : retry.factor
  };
}

function throwInvalidSettings(message: string): never {
  throw new PrinterError({
    code: "ERR_INVALID_PRINTER_SETTINGS",
    message
  });
}

function isFileNotFound(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ENOENT");
}
