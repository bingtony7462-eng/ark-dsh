# ark-dsh：明日方舟自動遊玩 dsh 隨插即用插件組

需求來源：開發規格書 v1.0 + 開發指令 v1.1（衝突時以 v1.1 為準，見文末「規格衝突」）。

## ADB 戰鬥參數預檢（不執行遊戲）

本機已有戰鬥插件的開發者：請以 `await ctx.arkMaa.buildFightArgs({ stage, times, medicine }, signal)` 取代舊的 `run fight --stage` 參數建構器。回傳格式為 `['fight', stage, '--times', …, '--medicine', …, '--stone', '0', '--client-type', 客戶端, '-a', 已連線序號, '-p', 設定的Profile]`。客戶端由 `server` 推導（`cn→Official`、`tw→Txwy`、`jp→YoStarJP`、`global→YoStarEN`），可用 `clientType` 覆寫但必須與伺服器一致；伺服器未設定時直接報錯。不帶 `--client-type` 時 maa-cli 只載入國服資源，台服繁中文字無法比對，戰鬥會在進編隊前失敗。profile 的 `[connection] config` 是 ADB 連線設定名，不是遊戲客戶端。`maa copilot`（v0.7.8）不接受 `--client-type`，所以作業改用 `await ctx.arkMaa.buildCopilotArgs({ file, sha256, formation, loopTimes }, signal)`：它會檢查作業是一般作業 JSON、核對 SHA-256、把副本固定到資料目錄的 `copilot/<sha256>.json`，再寫出 `maa-tasks/` 任務檔（頂層 `client_type` 依伺服器推導、`startup`/`closedown` 為 `false`、`use_sanity_potion` 為 `false`），回傳 `['run', 任務檔路徑, '-a', 序號, '-p', profile]`。執行前請以 `verifyPinnedCopilot(pinned_path, sha256)` 再核對一次。只接受本機絕對路徑的 `.json`，不接受 `maa://` 代碼（下載與預覽須在呼叫前完成）。此方法不是批准或執行入口；實際執行請用 ark-auto（見下方）。呼叫端之後仍須執行帳號、門禁與資源上限檢查。

只有明確選用 ADB 才會建立參數。`maa_probe.profile` 顯示指定 profile 的檔案位置或錯誤，不代表內容已驗證。若缺少檔案，請以執行 dsh 的同一 Windows 帳號跑 `maa-cli dir config`，再互動執行 `maa-cli init -n default -f toml`（如有自訂名稱，請替換 `default`；macOS 使用 `maa`），核對 ADB 與臺服設定。不要使用 `--force`，也不必為 Windows 原生視窗模式初始化 ADB。

## 一鍵安裝（隨插即用，免手改路徑與設定檔）

目前已照社群主流 dsh 插件（`dsh.bundle` + `cordis.patch.yml` + 預編譯 `lib/*.js`）打包，**不需要自己複製 YAML、不需要手改絕對路徑、也不需要在安裝時跑 TypeScript 編譯**：

```sh
# 1. 直接從 GitHub 裝進你的 dsh profile（例如 web）：
dsh plugin --profile web add github:bingtony7462-eng/ark-dsh

# 若你用的是桌面端（DSH Desktop），請在「設定 → 插件」安裝，或先下載壓縮包 / git clone 後在終端機裝本地目錄：
# git clone https://github.com/bingtony7462-eng/ark-dsh.git
# dsh plugin --profile web add ./ark-dsh
```

裝好後重啟一次 dsh，直接在對話框跟 DeepSeek 說：
- **「幫我把方舟插件設成台服，並檢查現在的連線狀態」**

AI 就會自動呼叫 `ark_configure` 把伺服器存進本機資料庫，接著呼叫 `ark_status` 自動偵測你的遊戲視窗（Windows PC 版 / Mac PlayCover / 模擬器）並截圖驗證。全程免改設定檔。

---

## 目前階段：v1.1（P0 環境 + ark-guard 門禁 + ark-auto 日常；均尚未通過實機驗收）

| 模組 | 階段 | 狀態 |
|---|---|---|
| ark-core | P0 | 設定、SQLite + JSONL 落地、run_id、`ark_status`、`ark_configure`（對話內免改檔設定） |
| ark-device | P0 | PlayCover / ADB / Windows PC（win32）後端，支援 `auto` 自動偵測、連線探測、截圖、全黑/單色/低解析度判定 |
| ark-maa | P0 | `maa_probe`：自動尋找本機安裝路徑、版本、MaaCore 是否就緒、子命令；argv / 任務檔建構 |
| ark-guard | v1.1 | 武裝開關（人工）、碎石 0、理智藥單次/每日上限、信用購買與公招加急預設禁止、熔斷（人工批准才解除）、未宣告工具拒絕 |
| ark-auto | v1.1 | MAA 日常一條龍：`ark_auto_daily / fight / copilot / startup / task / stop / status`，全部經 maa-cli 子程序 |
| ark-box / ark-guide / ark-copilot / ark-planner | P2 | 佔位 |
| ark-strategy | P3 | 佔位 |

---

## ark-auto：MAA 日常一條龍（v1.1）

ark-auto 不點畫面、不用 `device_tap` / `device_swipe`；所有遊戲操作都交給 maa-cli 子程序。

### 開始用之前（一定要由「人」做）

1. 先確認 `ark_status` 能截到有效畫面、`maa_probe` 顯示 `core_ready: true`，並用 `ark_configure` 設成 `server: tw`、`runtime: adb`、`adb_serial: 127.0.0.1:16384`（MuMu）。
   - adb 不在 PATH 時，`ark-device` 會自動找 MuMu（`C:\Program Files\Netease\<MuMu 資料夾>\nx_main\adb.exe` 或 `shell\adb.exe`）與 Android SDK 的 adb；`ark_status` 的 `detail.adb_path` 會顯示實際用的路徑。
   - **maa-cli 不會自動找 adb**：若 `ark_status` 出現 `maa_cli_hint`，請在 maa-cli 的 profile（`maa dir config` 底下 `profiles\default.toml`）設 `[connection]` 的 `adb_path = 'C:\Program Files\Netease\MuMuPlayer\nx_main\adb.exe'`。Windows 路徑要用**單引號**，TOML 的雙引號會把反斜線當跳脫字元。
2. 第一次建議在 profile 的 `cordis.patch.yml` 把 ark-auto 設成 `dryRun: true`，叫 AI 跑一次 `ark_auto_daily`，看回傳的 argv 與 `task_file` 內容。dryRun 不需要武裝、不啟動任何程序。
3. 確認沒問題後，**由你自己**在設定檔把 ark-guard 改成 `armed: true`（沒有任何工具能改這個值），並把 ark-auto 的 `dryRun` 改回 `false`：

```yaml
- id: ark-guard
  config:
    armed: true
    medicinePerTaskLimit: 0   # 要用理智藥才調高
    medicineDailyLimit: 0
- id: ark-auto
  config:
    dryRun: false
```

### 工具

| 工具 | 層級 | 做什麼 |
|---|---|---|
| `ark_auto_status` | query | dryRun、正在跑的 run_id / pid、上次結果、ark-guard 狀態 |
| `ark_auto_daily` | action | `maa run <任務檔>`；預設 StartUp / Recruit / Infrast / Mall，可加 Fight、Award |
| `ark_auto_fight` | action | `maa fight <關卡> --times N --medicine M --stone 0 [--series S] [-D id=n] --client-type …` |
| `ark_auto_copilot` | action | 已下載的本機作業 `.json` + SHA-256；固定副本後執行前再核對 |
| `ark_auto_startup` | action | `maa startup <客戶端>` |
| `ark_auto_task` | action | 資料目錄 `maa-tasks/` 內的自訂 JSON 任務檔；白名單校驗後執行正規化副本 |
| `ark_auto_stop` | configure | 中止並終止整棵程序樹（熔斷時也能用） |
| `ark_guard_status` | query | 武裝、熔斷、今日理智藥帳本 |
| `ark_guard_reset` | approval | 解除熔斷，每次都要人工批准（ask） |

執行類工具預設背景執行（設定 `ark-auto.background`，預設 `true`），呼叫會立即回傳 `run_id`，不會把整輪對話卡住最長 30 分鐘：

- DSH 有背景工作服務（`ctx.jobs`，0.2.x 起）時，任務會登記成 `ark-auto-…` 背景工作，完成時 DSH 會自動通知 agent，不用輪詢；也可以用 `job_kill` 或 `ark_auto_stop` 中止。
- 沒有 `ctx.jobs`（舊版 DSH）時退回輪詢：用 `ark_auto_status` 看結果。
- 單次呼叫可加 `background: false` 改成前景等待。

同時只會跑一個任務，第二個會回 `already-running` 與 pid。插件卸載、熱重載或 dsh 正常結束時，會立即終止仍在跑的 maa-cli 整棵程序樹並熔斷（結果不明），不會留下繼續操作遊戲的孤兒程序。dsh 被強制結束（工作管理員結束、當機）時無法攔截，請在下次開始前確認模擬器畫面。

### 固定的安全參數

- **Fight**：`stone` 永遠 0（帶其他值直接拒絕）；理智藥受 `medicinePerTaskLimit` 與 `medicineDailyLimit`（04:00 換日，預留即算已用）限制；不上傳企鵝 / 一圖流。
- **Recruit**：`select [4]`、`confirm [3,4]`、`times 4`、`expedite false`（需 `allowRecruitExpedite`）。
- **Infrast**：`mode 0`、無人機 `_NotUse`、`replenish false`（不自動補源石碎片）。
- **Mall**：只拜訪好友領信用，`shopping false`（MaaCore 預設是 true，所以一定寫明）；需 `allowCreditPurchase` 才購買，購買時仍排除加急許可等。
- **Award**：`recruit false`（每日免費單抽屬抽卡），其他領取照做。
- 不開放：Roguelike、Copilot（走 `ark_auto_copilot`）、SingleStep、Reclamation、條件分支（variants / strategy）、Infrast 自訂排班檔。

### 結果怎麼判讀

每次回傳都分開列 `run_kind`、`battle_result`、`stars` / `goal_met`、`auto_deploy_available`、`stop_reason` / `evidence`。

- 只有 maa-cli 結束時印出的 Summary 算證據。Fight 任務 `Completed` 且有掉落紀錄 → `battle_result: settlement_seen`；其他一律 `unknown`。`stars` / `goal_met` 目前一律 `null`（MAA 沒有回報）。
- **熔斷**（停止 → 截圖 → 在工具結果回報 → 等人工）：開跑前畫面全黑、逾時、非零結束、沒有 Summary、任務 Error / Unfinished / Stopped / Unstarted、Summary 顯示用了碎石、理智藥超過預留、手動 stop（結果不明）。熔斷後所有執行類工具被拒，只能由人檢查後用 `ark_guard_reset` 解除。
- 沒有自動重試，也不會自動解鎖下一關。

### 測試範圍

- 單元測試（模擬）：dryRun 不 spawn（注入 CommandRunner）、stone=1 拒絕、理智藥超過單次/每日上限拒絕、超過 maxRuntimeMs 終止整棵程序樹、stop 後無孤兒程序、熔斷與解除、自訂任務檔白名單、Summary 解析。
- 真實 maa-cli v0.7.8（Linux 沙盒，無模擬器）：產生的台服日常 / 自訂任務檔都能被 `maa run --dry-run` 解析，並載入 `Using global resource: txwy`；之後因沙盒沒有 MaaCore 而停止。**尚未在實機 MuMu + 台服跑過任何任務。**

---

## 前置準備：依你的系統安裝對應版本的 MAA

> 這個插件需要搭配 **maa-cli**（命令列）+ **MaaCore**（核心與資源檔）。
> **macOS 和 Windows 要裝不同版本的 maa-cli**，請只照你那台電腦的段落做，不要混用。
> 裝完不用手改設定：`ark-maa` 會自動掃描 PATH 以及 winget / Homebrew 的預設安裝位置。

| 你的電腦 | 遊戲怎麼跑 | maa-cli 安裝方式 | 安裝後的指令名 | 自動偵測順序 (`runtime: auto`) |
|---|---|---|---|---|
| Windows 10/11（x64） | 官方 PC 客戶端（GRYPHLINK 啟動器）或 MuMu 12 | winget | `maa-cli` | 先找 `win32` 視窗，再找 `adb` |
| macOS（Apple Silicon） | PlayCover 或 Android 模擬器 | Homebrew | `maa` | 先找 `playcover`，再找 `adb` |

### Windows 版（PowerShell，以系統管理員身分執行）

```powershell
# 1. Windows 版 maa-cli（不要用 brew，也不要裝圖形版 MaaAssistantArknights）
winget install --id MaaAssistantArknights.maa-cli -e --source winget

# 2. MaaCore 需要 VC++ 執行庫（管理員）
winget install "Microsoft.VCRedist.2015+.x64" --override "/repair /passive /norestart" --uninstall-previous --accept-package-agreements --force

# 3. 開一個新的 PowerShell 視窗讓 PATH 生效，下載 MaaCore + 資源
maa-cli install
maa-cli version        # 確認 MaaCore 已就緒
```

注意：
- winget 裝出來的指令名是 **`maa-cli`**（更新請用 `winget upgrade MaaAssistantArknights.maa-cli`）。即使你還沒重開 dsh 導致 PATH 還沒刷新，`ark-maa` 也會自動去 `%LOCALAPPDATA%\Microsoft\WinGet` 找執行檔。
- 若不想用 winget，也可用官方腳本（裝完指令名是 `maa`）：
  `Invoke-WebRequest -Uri "https://raw.githubusercontent.com/MaaAssistantArknights/maa-cli/main/install.ps1" -OutFile install.ps1; .\install.ps1`

### macOS 版（終端機）

```sh
# 1. macOS 版 maa-cli（不要下載 Windows 的 .exe / .zip）
brew install MaaAssistantArknights/tap/maa-cli

# 2. 下載 MaaCore + 資源
maa install
maa version            # 確認 MaaCore 已就緒
```

官方安裝說明：[maa-cli 安裝與編譯](https://docs.maa.plus/en-us/manual/cli/install.html)。

---

## P0 實機驗收

你可以直接在 dsh 對話裡叫 AI 跑 `ark_status`，也可以在終端機直接跑驗收腳本（不經過模型、不操作遊戲）：

```sh
git clone https://github.com/bingtony7462-eng/ark-dsh.git
cd ark-dsh
npm install
npm run p0             # 隨插即用：預設 server=tw、runtime=auto 自動偵測並截圖
```

### P3 前置：MaaCore 直連探測（只讀，選做）

P3「AI 自己打」會用獨立的 Python 橋接程式直接載入 maa-cli 已安裝的 MaaCore（設計見 [docs/p3-maacore-bridge.md](docs/p3-maacore-bridge.md)）。下面這支腳本只連線、讀版本、截一張圖，**不點擊、不開始任何任務**；需要 Python 3.8 以上，執行前請先停止 ark_auto / maa：

```powershell
python scripts\probe-maacore.py --adb-serial 127.0.0.1:16384
```

maa-cli 和 adb 不在 PATH 時會自動找（winget 安裝的 `maa-cli.exe`、MuMu 的 `nx_main\adb.exe` / `shell\adb.exe`、Android SDK）。自動找不到再加 `--maa "<maa-cli.exe 完整路徑>"` 或 `--adb-path "<adb.exe 完整路徑>"`。

2026-12-06 實機結果（Windows + MuMu + 台服）：MaaCore v6.23.1 與 maa-cli 一致、6 層資源含 `global/txwy` 全部載入、ADB `127.0.0.1:16384`（config `General`）連線成功、截圖 1280×720 非全黑、收到 9 筆回調、沒有啟動任何任務，11 項全部通過。

報告寫到同一個 `acceptance` 資料夾（`probe-maacore-<時間>.json`、`.png`、回調訊息 `.jsonl`）。`ok: true` 才代表這條路在你的電腦上可行。

### Windows + 官方 PC 客戶端（台服 GRYPHLINK 啟動器）注意事項

1. 先用啟動器**手動開好遊戲**（MAA 的 PC 控制器不支援自動啟動遊戲，見 MAA issue #17653）。
2. 視窗不要最小化，建議 16:9（例如 1920×1080 視窗化）。
3. 用「以系統管理員身分執行」開 PowerShell 或啟動 dsh（遊戲以管理員權限執行時，一般權限讀不到它的視窗）。
4. 若視窗標題不是預設的 `明日方舟` 或 `Arknights`：
   - 在 dsh 對話裡直接跟 AI 說：`視窗標題是 XXX`（AI 會用 `ark_configure` 記住）；
   - 或跑腳本時加上參數：`npm run p0 -- --window-title "實際標題" --process-name Arknights.exe`。

報告會寫入 `%APPDATA%\ark-dsh\acceptance\`（macOS 為 `~/Library/Application Support/ark-dsh/acceptance/`）。

### 截圖方式與 Windows 執行路徑限制（P1 前要決定）

- **截圖**：Windows 用 PowerShell + Win32 `PrintWindow`（強制 UTF-8 輸出，並自動濾除官方啟動器的 640×480 隱藏佔位視窗；只讀畫面，不送任何點擊/按鍵）。
- **管理員權限（ACE 提權）**：台服官方 PC 版帶 ACE 反作弊並以管理員權限運行；若 dsh 或 PowerShell 不是以系統管理員身分啟動，`PrintWindow` 會回傳 `false`，此時插件會明確提示請以系統管理員身分啟動。若提權後硬體加速仍導致截到全黑畫面，`ark_status` 會如實回報「畫面全黑」，不會假裝成功。P0 只讀畫面；之後若要送輸入，風險需自行評估。
- **P1 執行路徑**：**maa-cli 穩定版還不支援連接 PC 客戶端**（PR #543 / #575 尚未合併），所以 `ark_status.maa.execution_path` 在 `win32` 會如實回報 `blocked`。進入 P1 前請三選一：
  - **A. MuMu 12 + ADB**：在 Windows 裝 MuMu 12 跑台服 Android 版（MAA 官方推薦、最穩）。
  - **B. 自建 MaaCore 橋接**：`ark-maa` 直接載入 `MaaCore.dll` 呼叫 `AsstAttachWindow`（不經 maa-cli，需較多實機測試）。
  - **C. 等 maa-cli 合併 PC 支援**：合併後 `maa_probe` 會自動偵測 `connection` 子命令。

---

## 進階：單獨停用模組或手動覆寫設定

安裝 `ark-dsh` bundle 後，十個插件（`ark-core`、`ark-device`、`ark-maa`、`ark-guard`、`ark-box`、`ark-guide`、`ark-copilot`、`ark-planner`、`ark-strategy`、`ark-auto`）各自擁有獨立 `id`。若你想在自己的 profile 裡停用某個插件（例如停用 `ark-strategy`），只需在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 加上：

```yaml
- id: ark-strategy
  disabled: true
```

若你是從 dsh 原始碼開發環境用 `--patch` 啟動，也可參考倉庫內的 `cordis.example.yml`。

---

## 已確認的 API 依據（不臆測）

- 打包與掛載契約：依 dsh 官方 `dsh-app-boot` / `dsh-plugin-manager` 實作，`package.json` 宣告 `dsh.bundle.patch = "./cordis.patch.yml"`、`engines.dsh >= 0.1.0-alpha.0`、以及覆蓋 0.0.1 至 0.2.3 各預發布線的 `peerDependencies`，並隨倉庫預編譯 `lib/*.js` 免除 pnpm `allowBuilds` 阻擋。
- 工具註冊與門禁：`defineTool`、`ToolsService.register/guard/execute`、`PreToolDecision`（`allow`/`deny`/`ask`）取自 `@deepseek-ai/dsh-tools` 型別定義，並在測試中實際執行。
- maa-cli 子命令基準取自 maa-dsh-skill 收錄的 v0.7.5 `--help`；**正式基準以你本機 `maa --help` / `maa-cli --help` 為準**（`maa_probe` 會讀實際輸出並存入 SQLite）。

## 規格衝突（v1.0 vs v1.1，已依 v1.1 處理）

1. 模組數：v1.0 八個，v1.1 九個（新增 ark-strategy）。
2. 碎石：v1.0「UI 明確批准單次」、功能 C 有 `/approve 碎石1`；v1.1 所有自動模式 stone=0 且禁止遠端碎石批准。
3. 失敗處理：v1.0「首次失敗就換人重試、失敗 2 次換攻略」；v1.1 follow 模式不得擅自換人或換作業，自主嘗試上限 5 次。
4. 熔斷門檻：v1.0 同關連敗 3 次；v1.1 自主嘗試每關 5 次。兩者並存待確認（建議：follow 模式 3 次，self 模式 5 次）。
5. 階段：v1.0 的 P3=B 站 L3、P4=影片 L4；v1.1 改為 P3=自己打、P4=混合推圖，B 站與影片移到 P5。
6. 子命令：v1.0 設計了 `maa_infrast` / `maa_recruit`，但 maa-cli v0.7.5 沒有這兩個子命令 → 依 v1.1 改走 `maa run` + 任務檔。
7. 「戰鬥中漏怪立刻退出可返還理智」（v1.0 4.7）是未驗證的遊戲規則，v1.1 未提及，暫不實作。
8. maa-dsh-skill 預設基建 `replenish = true`（自動補貨源石碎片，會花資源）。依 v1.1 紅線 4，P1 預設會關掉，需授權才開。
9. 平台：v1.1 規定資料放 `~/Library/Application Support/ark-dsh/`（macOS 路徑），Windows 改用 `%APPDATA%\ark-dsh\`；v1.1 的 Cookie 存 Keychain，Windows 上對應 Windows 認證管理員（P5 才用到，屆時實作）。
10. 運行方式：v1.0/v1.1 只列 PlayCover / 模擬器；新增 Windows 官方 PC 客戶端（win32），P0 可驗收，P1 起執行路徑見上方選項。
11. ark-auto v1.1 規格與既有規則的衝突（已依較嚴格者處理）：
    - 開發規則 4「未通過驗收不得進入下一階段」：P0 尚未完成實機驗收，ark-auto 依使用者指示先行實作，但預設未武裝（`armed: false`），需人工開啟。
    - 舊註解寫「maa_fight 等需 approval」；ark-auto 規格把執行類工具定為 action（不逐次 ask），改由武裝開關 + 帳本 + 熔斷門禁。
    - 規格說「信用商店」：拆成領取（預設）與購買（需 `allowCreditPurchase`）；Award 的免費單抽視為抽卡，固定關閉。
    - `ark_auto_stop` 宣告為 configure 而非 action，確保熔斷 / 未武裝時仍可停止。
    - 手動 stop 也會熔斷（結果不明 → 等人工）。
    - 作業以 job id 下載未實作（外部 API 需先寫探測腳本），`ark_auto_copilot` 只吃本機檔案 + SHA-256。
    - Roguelike 不在日常白名單。
    - 帳號不符熔斷尚未實作：maa-cli 不回報目前登入帳號。
    - 「通知」目前只透過工具結果的 `notify` 欄位與稽核紀錄；dsh 沒有找到已驗證的推播 API。
    - 規格提到的 `execute.ts`、`runMaaCommand`、`buildStartupArgs`、`clientTypeForServer`、`prepareCopilotRun`、版本 `0.1.2-p1` 在 0.1.5 上游都不存在，改用既有的 `resolveClientType`、`prepareCopilot`、`fightArgv`。
    - 若同一個 dsh 同時裝了其他 `ark_*` / `device_*` 插件（例如本機 ark-dsh-v2），ark-guard 會因為它們不在本插件的宣告表而拒絕；請只保留一套。

## 更新紀錄

- **1.1.2**：`ark-device` 的 adb 不在 PATH 時自動找 MuMu（`nx_main` / `shell`）與 Android SDK 的 adb，並提示 maa-cli profile 也要設 `adb_path`；`scripts/probe-maacore.py` 自動找 winget 安裝的 maa-cli 與 MuMu 的 adb，執行中偵測同時涵蓋 `maa.exe` 與 `maa-cli.exe`；新增 P3 MaaCore 橋接設計草案（`docs/p3-maacore-bridge.md`）。
- **1.1.1**：修正插件卸載 / dsh 結束時 maa-cli 不會停止的問題（孤兒程序）；執行類工具改為預設背景執行，並在 DSH 提供 `ctx.jobs` 時登記為背景工作（完成自動通知）；任務檔改為通過 ark-guard 授權後才寫出；新增跨平台程序樹終止測試與 GitHub Actions CI（ubuntu / macOS / Windows）。
- **1.1.0**：新增 ark-guard 實作（武裝、碎石 0、理智藥帳本、熔斷、approval→ask、未宣告工具拒絕）與 ark-auto（daily / fight / copilot / startup / task / stop / status）；`maa fight` 參數支援 `--series` 與 `-D`；新增整棵程序樹終止的子程序執行器。
- 0.1.5：copilot 改走 `maa run` 任務檔，頂層 `client_type` 讓台服載入 txwy 資源。
- 0.1.4：fight 帶 `--client-type`。
- 0.1.3：fight argv 與 profile 修正。
- 0.1.2：dsh 回報的 4 個錯誤修正。
