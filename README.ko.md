<div align="center">

# 🖨️ node-printer

**Node.js와 Electron을 위한 통합 ESC/POS 출력 API**

Network · Serial · Bluetooth · CUPS · Windows Spooler

[![npm version](https://img.shields.io/npm/v/@maxxuxx/node-printer?style=flat-square&logo=npm&color=CB3837)](https://www.npmjs.com/package/@maxxuxx/node-printer)
[![npm downloads](https://img.shields.io/npm/dm/@maxxuxx/node-printer?style=flat-square&color=CB3837)](https://www.npmjs.com/package/@maxxuxx/node-printer)
[![CI](https://img.shields.io/github/actions/workflow/status/maxxuxx/node-printer/ci.yml?branch=main&style=flat-square&logo=githubactions&logoColor=white&label=CI)](https://github.com/maxxuxx/node-printer/actions/workflows/ci.yml)
[![License](https://img.shields.io/npm/l/@maxxuxx/node-printer?style=flat-square&color=blue)](LICENSE)

[빠른 시작](#-빠른-시작) · [연결 방식](#-연결-방식) · [플랫폼](#-플랫폼) · [API 문서](docs/api.kr.md) · [English](README.md)

</div>

## ✨ 주요 기능

- 🔌 **하나의 API** — 코드는 그대로 두고 target만 바꿔 프린터 전환
- 📦 **네이티브 prebuild 포함** — 설치할 때 컴파일러 불필요
- 🧾 **영수증 빌더** — 품목, 합계, 표, QR, 바코드, 이미지, 금전함
- 🌏 **한중일 문자 폭 계산** — `cp949`, `cp932`, `gb18030` 등에서도 열 정렬 유지
- 🩺 **상태와 용지 폭 조회** — 프린터 상태를 읽고 용지에 맞는 columns 계산
- 🛡️ **안전한 전송** — 프린터별 대기열, 타임아웃, 출력 취소, 오류 코드
- 🟦 **TypeScript** — ESM과 CommonJS 타입 포함

## 🚀 빠른 시작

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

## 🔌 연결 방식

| 연결 방식       | Target                                                 |
| --------------- | ------------------------------------------------------ |
| 네트워크 (TCP)  | `{ type: "network", host: "192.168.0.50", port: 9100 }` |
| 시리얼          | `{ type: "serial", path: "COM3", baudRate: 9600 }`      |
| OS 프린터 큐    | `{ type: "system", printerName: "Receipt" }`            |
| Windows Spooler | `{ type: "winspool", printerName: "Receipt" }`          |
| CUPS            | `{ type: "cups", printerName: "Receipt" }`              |
| Bluetooth SPP   | `{ type: "bluetooth", mode: "spp", path: "COM5" }`      |

`system`은 현재 OS에 맞춰 Windows Spooler 또는 CUPS를 선택합니다. Bluetooth LE는 앱에서 어댑터를 직접 제공해야 합니다

```ts
import { getPaperInfo, getStatus, listPrinters } from "@maxxuxx/node-printer";

const target = { type: "system", printerName: "Receipt" } as const;

const printers    = await listPrinters("system");
const status      = await getStatus(target);    // online, paperOut, coverOpen, ...
const { columns } = await getPaperInfo(target); // createReceipt({ columns })에 전달
```

## 💻 플랫폼

| OS                       | Network | Serial | CUPS | Windows Spooler |
| ------------------------ | :-----: | :----: | :--: | :-------------: |
| Windows x64, ia32, arm64 |   ✅    |   ✅   |  —   |       ✅        |
| macOS x64, arm64         |   ✅    |   ✅   |  ✅  |        —        |
| Linux x64, arm64         |   ✅    |   ✅   |  ✅  |        —        |
| Android arm, arm64       |   ⚠️    |   ⚠️   |  —   |        —        |

⚠️ 실험적 지원이며 런타임과 장치 권한에 따라 다릅니다

**Node.js 20 이상**이 필요합니다. Electron에서는 renderer가 아닌 main process에서 호출합니다

## 🛠️ 기술 스택

| 영역         | 스택 |
| ------------ | ----- |
| 라이브러리   | ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Node.js](https://img.shields.io/badge/Node.js-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white) ![iconv-lite](https://img.shields.io/badge/iconv--lite-555555?style=flat-square) |
| 네이티브     | ![C++17](https://img.shields.io/badge/C++17-00599C?style=flat-square&logo=cplusplus&logoColor=white) ![Node-API](https://img.shields.io/badge/Node--API-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white) ![SerialPort](https://img.shields.io/badge/SerialPort-555555?style=flat-square) |
| 빌드/테스트  | ![pnpm](https://img.shields.io/badge/pnpm-F69220?style=flat-square&logo=pnpm&logoColor=white) ![tsup](https://img.shields.io/badge/tsup-FF6B00?style=flat-square) ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white) ![ESLint](https://img.shields.io/badge/ESLint-4B32C3?style=flat-square&logo=eslint&logoColor=white) ![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white) |
| 테스트 UI    | ![Svelte](https://img.shields.io/badge/Svelte-FF3E00?style=flat-square&logo=svelte&logoColor=white) ![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white) |

## 📚 문서

- [API 사용 문서](docs/api.kr.md) — target, 영수증 빌더, 프린터 저장, 출력 취소, 오류 코드
- [인코딩 문서](docs/encoding.kr.md) — 지원 인코딩과 ESC/POS code page

## 🧑‍💻 개발

```bash
corepack enable
pnpm install
pnpm lint && pnpm typecheck && pnpm test
pnpm build
pnpm test-server   # 프린터 테스트 UI: http://localhost:3007
```

<details>
<summary>Windows Spooler prebuild 다시 빌드하기</summary>

Visual Studio C++ Build Tools와 Windows SDK가 설치된 Windows에서 실행합니다

```powershell
winget install --id Microsoft.VisualStudio.2022.BuildTools --exact --override "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --add Microsoft.VisualStudio.Component.VC.Tools.x86.x64 --add Microsoft.VisualStudio.Component.VC.Tools.ARM64 --add Microsoft.VisualStudio.Component.Windows11SDK.26100 --includeRecommended"

pnpm --filter @maxxuxx/node-printer build
pnpm --filter @maxxuxx/node-printer prebuild:all
pnpm --filter @maxxuxx/node-printer pack:check
```

</details>

버그 제보와 수정, 실제 프린터 테스트 기록은 [Issues](https://github.com/maxxuxx/node-printer/issues)에서 환영합니다

## 📄 라이선스

[MIT](LICENSE)
