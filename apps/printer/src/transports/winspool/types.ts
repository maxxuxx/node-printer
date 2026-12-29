import type { PrintResult, WinspoolPrinterTarget } from "#core";

export interface WinspoolPrinterInfo {
  name       : string;
  isDefault  : boolean;
  status    ?: number;
  attributes?: number;
  driverName?: string;
  portName  ?: string;
}

export interface WinspoolNativePrinterInfo {
  name       : string;
  status    ?: number;
  attributes?: number;
  driverName?: string;
  portName  ?: string;
}

export interface WinspoolPrintRawOptions {
  printerName  : string;
  data         : Uint8Array;
  documentName?: string;
  // 0이 아닌 값을 넣으면 native worker가 job을 취소합니다
  cancelFlag  ?: Int32Array;
}

export interface WinspoolPrintControl {
  timeoutMs?: number;
  signal   ?: AbortSignal;
}

export interface WinspoolCapabilities {
  printableWidthDots?: number;
  widthMm           ?: number;
  dpi               ?: number;
}

export interface WinspoolJobInfo {
  jobId        : number;
  status       : number;
  position     : number;
  totalPages   : number;
  pagesPrinted : number;
  documentName?: string;
  statusText  ?: string;
}

export type WinspoolJobState =
  | "queued"
  | "spooling"
  | "printing"
  | "completed"
  | "paused"
  | "error"
  | "unknown";

export interface WinspoolJobStatus {
  jobId : number;
  state : WinspoolJobState;
  raw  ?: WinspoolJobInfo;
}

export interface WinspoolJobMonitorOptions {
  timeoutMs?: number;
  pollMs   ?: number;
}

export interface WinspoolBinding {
  listPrinters(): Promise<WinspoolNativePrinterInfo[]>;
  getDefaultPrinter(): Promise<string | null>;
  printRaw(options: WinspoolPrintRawOptions): Promise<{
    jobId       ?: number;
    bytesWritten: number;
  }>;
  getPrinterCapabilities?(printerName: string): Promise<WinspoolCapabilities>;
  getJobInfo?(printerName: string, jobId: number): Promise<WinspoolJobInfo | null>;
}

export type WinspoolPrinter = {
  readonly target: WinspoolPrinterTarget;
  print(data: Uint8Array, signal?: AbortSignal): Promise<PrintResult>;
};
