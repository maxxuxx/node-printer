<div align="center">

# 🖨️ node-printer

**One ESC/POS printing API for Node.js and Electron**

Network · Serial · Bluetooth · CUPS · Windows Spooler

[![npm version](https://img.shields.io/npm/v/@maxxuxx/node-printer?style=flat-square&logo=npm&color=CB3837)](https://www.npmjs.com/package/@maxxuxx/node-printer)
[![npm downloads](https://img.shields.io/npm/dm/@maxxuxx/node-printer?style=flat-square&color=CB3837)](https://www.npmjs.com/package/@maxxuxx/node-printer)
[![CI](https://img.shields.io/github/actions/workflow/status/maxxuxx/node-printer/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/maxxuxx/node-printer/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@maxxuxx/node-printer?style=flat-square&color=blue)](LICENSE)

[Quick Start](#-quick-start) · [Connections](#-connections) · [Platforms](#-platforms) · [API Docs](docs/api.md) · [한국어](README.ko.md)

</div>

## ✨ Features

- 🔌 **One API** — switch printers by changing the target, not the code
- 📦 **Prebuilt native addons** — no compiler needed on install
- 🧾 **Receipt builder** — items, totals, tables, QR, barcodes, images, and cash drawer
- 🌏 **CJK-aware layout** — columns stay aligned in `cp949`, `cp932`, `gb18030`, and more
- 🩺 **Status and paper width** — read printer state and match columns to the paper
- 🛡️ **Safe delivery** — per-printer queue, timeouts, cancellation, and typed errors
- 🟦 **TypeScript** — bundled types for ESM and CommonJS

## 🚀 Quick Start

```bash
npm install @maxxuxx/node-printer
```

```ts
import { createReceipt, print } from "@maxxuxx/node-printer";

const receipt = createReceipt({ paper: "58mm", encoding: "cp949" })
  .initialize()
  .title("HARU COFFEE", { bold: true })
  .divider()
  .items([
    { name: "아메리카노", quantity: 2, amount: 9000 },
    { name: "Cheesecake", quantity: 1, amount: 6500 }
  ])
  .divider()
  .totals([{ label: "TOTAL", amount: 15500, bold: true }])
  .qr("https://example.com/orders/1024")
  .feed(3)
  .cut()
  .encode();

await print({ type: "network", host: "192.168.0.50" }, receipt);
```

```text
          HARU COFFEE
--------------------------------
아메리카노 x2              9,000
Cheesecake x1              6,500
--------------------------------
TOTAL                     15,500
            [ QR ]
```

## 🔌 Connections

| Connection      | Target                                                 |
| --------------- | ------------------------------------------------------ |
| Network (TCP)   | `{ type: "network", host: "192.168.0.50", port: 9100 }` |
| Serial          | `{ type: "serial", path: "COM3", baudRate: 9600 }`      |
| OS queue        | `{ type: "system", printerName: "Receipt" }`            |
| Windows Spooler | `{ type: "winspool", printerName: "Receipt" }`          |
| CUPS            | `{ type: "cups", printerName: "Receipt" }`              |
| Bluetooth SPP   | `{ type: "bluetooth", mode: "spp", path: "COM5" }`      |

`system` picks Windows Spooler or CUPS for the current OS. Bluetooth LE needs an adapter supplied by your app

```ts
import { getPaperInfo, getStatus, listPrinters } from "@maxxuxx/node-printer";

const target = { type: "system", printerName: "Receipt" } as const;

const printers    = await listPrinters("system");
const status      = await getStatus(target);    // online, paperOut, coverOpen, ...
const { columns } = await getPaperInfo(target); // pass to createReceipt({ columns })
```

## 💻 Platforms

| OS                       | Network | Serial | CUPS | Windows Spooler |
| ------------------------ | :-----: | :----: | :--: | :-------------: |
| Windows x64, ia32, arm64 |   ✅    |   ✅   |  —   |       ✅        |
| macOS x64, arm64         |   ✅    |   ✅   |  ✅  |        —        |
| Linux x64, arm64         |   ✅    |   ✅   |  ✅  |        —        |
| Android arm, arm64       |   ⚠️    |   ⚠️   |  —   |        —        |

⚠️ Experimental, depends on the runtime and device permissions

Requires **Node.js 20+**. In Electron, call it from the main process, not the renderer

## 🛠️ Tech Stack

| Area         | Stack |
| ------------ | ----- |
| Library      | ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white) ![iconv-lite](https://img.shields.io/badge/iconv--lite-555555?style=flat-square) |
| Native       | ![C++17](https://img.shields.io/badge/C++17-00599C?style=flat-square&logo=cplusplus&logoColor=white) ![Node-API](https://img.shields.io/badge/Node--API-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white) ![SerialPort](https://img.shields.io/badge/SerialPort-555555?style=flat-square) |
| Build & test | ![pnpm](https://img.shields.io/badge/pnpm-F69220?style=flat-square&logo=pnpm&logoColor=white) ![tsup](https://img.shields.io/badge/tsup-FF6B00?style=flat-square) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white) ![ESLint](https://img.shields.io/badge/ESLint-4B32C3?style=flat-square&logo=eslint&logoColor=white) ![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white) |
| Test UI      | ![Svelte](https://img.shields.io/badge/Svelte-FF3E00?style=flat-square&logo=svelte&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white) |

## 📚 Documentation

- [API usage](docs/api.md) — targets, receipt builder, saved printers, cancellation, and error codes
- [Encoding guide](docs/encoding.md) — supported encodings and ESC/POS code pages

## 🧑‍💻 Development

```bash
corepack enable
pnpm install
pnpm lint && pnpm typecheck && pnpm test
pnpm build
pnpm test-server   # printer test UI at http://localhost:3007
```

<details>
<summary>Rebuild the Windows Spooler prebuilds</summary>

Run on Windows with Visual Studio C++ Build Tools and the Windows SDK installed

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --override "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --add Microsoft.VisualStudio.Component.Windows11SDK.26100 --includeRecommended"

pnpm --filter @maxxuxx/node-printer build
pnpm --filter @maxxuxx/node-printer prebuild:all
pnpm --filter @maxxuxx/node-printer pack:check
```

</details>

Bug reports, fixes, and test notes from real printers are welcome in [Issues](https://github.com/maxxuxx/node-printer/issues)

## 📄 License

[MIT](LICENSE)
