# ark-dsh：明日方舟自動遊玩 dsh 隨插即用插件組

需求來源：開發規格書 v1.0 + 開發指令 v1.1（衝突時以 v1.1 為準，見文末「規格衝突」）。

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

## 目前階段：v1.2（P0/P1/P2 A-B/L2/L3/P3 + ark-auto 日常 + copilot preflight；ark-guard 預設未武裝）

| 模組 | 階段 | 狀態 |
|---|---|---|
| ark-core | P0 | 設定、SQLite + JSONL 落地、run_id、`ark_status`、`ark_configure`（對話內免改檔設定） |
| ark-device | P0 + P3 | PlayCover / ADB / Windows PC（win32）後端、自動偵測、截圖；`device_tap`/`device_swipe`（tier=approval，只支援 adb，武裝＋人工批准才可能送輸入） |
| ark-maa | P0 + P3 | `maa_probe`（query）；`maa_fight`/`maa_copilot`/`maa_startup`（tier=action，只支援 adb，未武裝由 guard deny；執行前檢查 profile；`maa_copilot` 預設先跑 preflight，不可執行回 `status=blocked` 且不 spawn，`skip_preflight:true` 可繞過並記 `skipped_preflight`） |
| ark-guard | P1 | 已實作：宣告式門禁、碎石/理智藥上限、熔斷、稽核、通知。預設**未武裝** → 仍只能查詢 |
| ark-auto | v1.1 | 日常一條龍（7 工具）：`ark_auto_status`（query）、`ark_auto_daily`/`ark_auto_fight`/`ark_auto_copilot`/`ark_auto_startup`/`ark_auto_task`（action）、`ark_auto_stop`（configure）；經 maa-cli 子程序，dryRun 可先看 argv |
| ark-guide | P2 A+B+L2+L3 | `guide_search`（本地）、`guide_import`（configure）、`guide_search_remote`（L2 遠端檢索：`level_keyword` 伺服器端篩選／分頁掃描＋客戶端關卡過濾＋本地快取）、`guide_fetch_bili`（L3：B 站影片簡介＋置頂評論抽 prts:// 作業碼） |
| ark-box | P2 Phase A | `box_import`（configure）、`box_query`（query）、`box_find_substitute`（query，材料刷取效率）、`guide_box_build`（action，一鍵 OperBox→box：跑 maa run、解析 asst.log 的 OperBoxInfo 後匯入） |
| ark-copilot | P2 Phase B | copilot_validate / copilot_dry_run / copilot_diagnose（tier=query；只校驗、計算、歸因，**不執行、不呼叫 MAA**） |
| ark-copilot-preflight | v1.2 | `copilot_preflight`（tier=query）：作業 + box 的可執行性預檢（MMECH/MMISS/MZERO/MDATA/練度/UNKNOWN_CAP），只讀不算、不 spawn |
| ark-planner | P2 Phase C | `ark_record_stage`（configure：關卡狀態寫入 store）、`ark_list_stages`（query）、`ark_next_stage`（query：透明可解釋的下一關建議；無資料回 todo） |
| ark-strategy | P3 | 佔位 |

對外註冊三十一個工具：`ark_status`、`ark_configure`、`ark_record_stage`、`ark_list_stages`、`ark_next_stage`、`ark_screenshot`、`maa_probe`、`guide_search`、`guide_import`、`guide_fetch_bili`、`guide_box_build`、`box_import`、`box_query`、`box_find_substitute`、`copilot_validate`、`copilot_dry_run`、`copilot_preflight`、`copilot_diagnose`、`guide_search_remote`、`maa_fight`、`maa_copilot`、`maa_startup`、`device_tap`、`device_swipe`、`ark_auto_status`、`ark_auto_daily`、`ark_auto_fight`、`ark_auto_copilot`、`ark_auto_startup`、`ark_auto_task`、`ark_auto_stop`。
`query`／`configure` 類未武裝可用；`action`（maa_fight、maa_copilot、maa_startup、ark_auto_daily/fight/copilot/startup/task）與 `approval`（device_tap、device_swipe）**未武裝一律 deny**，
武裝後 action 放行、approval 還要人工批准（沒有 approval 服務時 fail-closed）。`ark_auto_*` 與 `maa_*` 的分工見下方「ark-auto 與 maa_* 的分工」。

`ark-guard` 載入後，`tier=query/configure` 的工具未武裝也可呼叫；其餘 `ark_*`（action/approval）在武裝前一律 deny。

### ark-auto 與 maa_* 的分工

- **`ark_auto_*`（v1.1，建議日常使用）**：日常一條龍，全部經 `maa run` 任務檔／`maa fight` 子程序；`ark_auto_daily` 可一次跑 StartUp/Recruit/Infrast/Mall（可加 Fight/Award），`ark_auto_status` 看目前任務，`ark_auto_stop` 中止整棵程序樹（結果不明會熔斷）。`ark_auto_copilot` **只吃本機 `.json` + SHA-256**（不吃 `prts://`／JSON 字串，餵錯會明確叫你去用 `maa_copilot`）。
- **`maa_fight`／`maa_copilot`／`maa_startup`（單步/進階）**：`maa_copilot` 直接吃 `prts://<id>`、`maa://<id>`、JSON 字串或本機 `.json`，一樣有 SHA-256 釘住與 `dry_run`；`maa_fight` 支援 optional stage、`series`、`drops`、`dry_run`；`maa_startup` 只負責進大廳。適合 L3 `guide_fetch_bili` 抽到的作業碼、或想把每一步拆開驗證時使用。
- 兩套都受同一套 ark-guard（武裝＋碎石 0＋理智藥上限＋熔斷）門禁；沒有 `ark_guard_*` 工具可以自我解除。

### P2 Phase A 資料來源決策（沒有實據就不假裝）

- **ark-guide**：不連 MAA 作業站 / B 站 / prts（端點未經驗證，規格書要求先探測再用），只讀
  `<dataDir>/guides/*.json`（自訂 `ark-guide/1` 格式，見 `src/ark-guide/library.ts`）。沒有檔案時回
  `{ ok:false, todo:true, reason, how_to_import }`，不假裝有資料。
- **ark-box**：帳號倉庫沒有已驗證的公開來源，且不該由插件自行抓取；只接受使用者匯入的 JSON
  （`box_import` 貼上或指定本機檔案），寫進 ArkStore SQLite（key `ark.box.roster`）。
  未匯入時 `box_query` 回 `todo:true`。
- 兩個模組的本地檢索/匯入都**沒有**網路請求；L2 遠端檢索要另外呼叫 guide_search_remote（見下節）。

### P2 Phase B 資料來源決策（copilot：只校驗/計算/歸因，絕不執行）

- **copilot_validate**：MAA Copilot JSON 的協議規則取自官方 Copilot Schema 文件
  （https://docs.maa.plus/en-us/protocol/copilot-schema.html；沿用 v1 已列的協議參考），
  只驗會讓 MAA 直接失敗的欄位；不修改輸入、不靜默修資料。`doc.title` 等缺失只給 warning。
- **copilot_dry_run**：純計算——動作時間軸、幹員清單、作業內**宣告的** `cost` 加總、操作衝突檢查；
  有匯入 box 時順便比對缺幹員/練度。沒有呼叫 MAA、沒有開遊戲、沒有送輸入。
- **copilot_diagnose**：只讀「使用者貼上的 log／本機 log 檔／`<dataDir>/logs/*.jsonl` 最新一份」做歸因；
  結構化 JSONL（ark-dsh 自己的日誌）是實測過的格式，MAA 原始 log 的文字規則屬 best-effort（報告會標明）。
- **guide_import**：與 box_import 對稱；整批驗證、壞資料整批拒絕、不半套寫入，寫入 `dataDir/guides/`。

執行類工具預設背景執行（設定 `ark-auto.background`，預設 `true`），呼叫會立即回傳 `run_id`，不會把整輪對話卡住最長 30 分鐘：

- DSH 有背景工作服務（`ctx.jobs`，0.2.x 起）時，任務會登記成 `ark-auto-…` 背景工作，完成時 DSH 會自動通知 agent，不用輪詢；也可以用 `job_kill` 或 `ark_auto_stop` 中止。
- 沒有 `ctx.jobs`（舊版 DSH）時退回輪詢：用 `ark_auto_status` 看結果。
- 單次呼叫可加 `background: false` 改成前景等待。

同時只會跑一個任務，第二個會回 `already-running` 與 pid。插件卸載、熱重載或 dsh 正常結束時，會立即終止仍在跑的 maa-cli 整棵程序樹並熔斷（結果不明），不會留下繼續操作遊戲的孤兒程序。dsh 被強制結束（工作管理員結束、當機）時無法攔截，請在下次開始前確認模擬器畫面。

### L2 遠端作業檢索（`guide_search_remote`）：先探測，再實作

探測紀錄（2026-11-24，實際請求與回應樣本）見 [`docs/copilot-search-probe.md`](docs/copilot-search-probe.md)。
結論：`GET https://prts.maa.plus/copilot/query?page=N&limit=M` 可用（分頁有效），
但 **`stage` / `level` / `keyword` 等參數全部被忽略**（total 永遠 45070、第一頁不變），站方**沒有關卡搜尋端點**；
`POST /copilot/query` → 405、`/copilot/search` 與 `/copilot/list` → 401（需登入）。

因此工具做成「分頁掃描（預設 4 頁 × 50 筆）→ 客戶端用 `content.stage_name` 過濾 → 可寫本地快取」，
並且**誠實回報掃描範圍**：輸出一定帶 `scanned`（頁數/筆數/停止原因）、`total_available`、`note`（只掃最近 N 筆，舊作業不會出現）。
- **`level_keyword`（v1.3.0）**：站方 `GET /copilot/query?level_keyword=<stage_name>` 支援伺服器端篩選（實測 `easy_13-19`→2 筆、`tough_13-19`→81 筆，回傳的 `stage_name` 全符合）。有給時預設**一頁抓完**（每頁 100、上限 200 筆），不需要掃多頁；`stage` 仍保留客戶端過濾能力。
- 固定 8 秒逾時；逾時／非 200／壞 JSON 一律 `{ ok:false, todo:true, reason }`，不吞錯、不編資料。
- 只送 `page` / `limit` / `level_keyword`，**不送 box/log 等使用者資料**。
- 結果寫入 `dataDir/guides/remote-<stage>-<hash>.json`（同一鍵覆寫同一檔、預設 6 小時 TTL；可被本地 `guide_search` 離線檢索）；
  `cache:false` 可強制重抓且不寫檔。
- 探測腳本：`scripts/probe-copilot-search.mjs`、`scripts/probe-copilot-query-params.mjs`（只做 GET、可重複執行、輸出 JSON）。

### 材料刷取效率（`box_find_substitute`）：CN 統計，TW 參考

探測紀錄見 [`docs/penguin-stats-probe.md`](docs/penguin-stats-probe.md)（2026-11-24 實測）。
企鵝物流（penguin-stats.io）只有 CN / US / JP / KR；**`server=TW` 直接 400**，台服沒有統計。

- 演算法：`每理智產出 = (quantity / times) / apCost`（matrix 的 times/quantity＋stages 的 apCost；
  同關多筆 row 先彙總；apCost≤0 / 缺關卡列入 excluded）。
- 樣本門檻：`times < min_samples`（預設 300）→ 標 `sample_insufficient:true` 並放 `low_confidence`，**不參與主排名**。
- 可選 `quantity`：附 `sanity_for_quantity = ceil(quantity / 每理智產出)`。
- 輸出**固定**帶 `data_source:{server:'CN', proxy_for:'TW', urls, fetched_at}` 與
  `note:"台服沒有企鵝物流統計；本結果是以 CN 資料推算的參考值，換池/版本落差可能不準"`（失敗回應也帶）。
- 8 秒逾時；失敗一律 `{ok:false, todo:true, reason}`；只做 GET、不送任何使用者資料。
- 三份回應合計 ~2.4 MB → 快取在 `dataDir/box/penguin/{items,stages,matrix}.json`，TTL 12 小時，`refresh:true` 強制重抓。
- 探測腳本：`scripts/probe-penguin-stats.mjs`。

### L3：`guide_fetch_bili`（B 站影片 → 作業碼）

探測事實見 [`docs/bilibili-l3-probe.md`](docs/bilibili-l3-probe.md)（2026-11-26）。
- **兩支端點的 UA 要求相反**：`web-interface/view` **不要自訂 UA**（自訂 Chrome UA → 412）；
  `reply/main` **要帶瀏覽器 UA**（預設 UA → `code:-352`）。實作在 `src/ark-guide/bili.ts`。
- 抽 `prts://` 與 `maa://` 作業碼（中文標點會斷乾淨）；desc 與置頂評論都掃，重複的碼去重（desc 優先）。
- 風控（HTTP 412／`-352`／`12002`）→ `ok:false` + `risk_control` + hint，**不拋錯**。
- 只允許 `api.bilibili.com`：從輸入解析 BV/av 後自己組 URL，其他主機／scheme 直接拒絕、零請求；
  不帶 cookie、不跟隨轉址、逾時 8 秒。
- 輸出：`{ok, video:{bvid,aid,title,owner,pubdate}, codes:[{code,source,author}], fetches, risk_control?, hint}`。

### ark-planner Phase C（關卡狀態與下一關建議）

- `ark_record_stage`（configure）：`{stage, cleared?, autodeploy?, sanity_cost?, note?}`，寫入 ark-core store 的 kv
  `ark.planner.stages`（只寫本機、不新增依賴）；更新時沒給的欄位保留舊值，`recorded_at` 每次更新。
- `ark_list_stages`（query）：列出記錄，可按 `cleared` / `autodeploy` 過濾。
- `ark_next_stage`（query）：**沒有任何記錄時回 `{ok:false, todo:true}`，明確要求先用 `ark_record_stage`，不編造建議。**
  - 有 `material`：**直接 import `box` 的核心函式 `findSubstitute()`**（和 `box_find_substitute` 同一支實作；不再巢狀呼叫工具，避免真實 dsh 的 `Tool batch execution failed`），只保留「已記錄且 cleared+autodeploy」的關卡，按每理智產出排序。
  - 沒 `material`：回已記錄關卡中 `sanity_cost` 最低的前 N 筆（沒有填 sanity_cost 就明說無法排序）。
  - 每條建議都帶 `why`；可選 `sanity` 只附加「可刷幾次」，不會用來過濾。

### P3 執行類工具（`maa_fight`／`maa_copilot`／`maa_startup`／`device_tap`／`device_swipe`）

- **只支援 adb**：`runtime=win32` 會明確拒絕（PC 端 maa-cli 沒有 AttachWindow，不硬跑）；`playcover` 也拒絕。
- **guard 是唯一開關**：未武裝時五個工具全部 deny（`[ark-guard:not-armed]`）；
  武裝後 `action` 放行、`approval` 轉 `ask`（由 dsh approval 服務決定，沒有服務時 fail-closed 拒絕）。
- **資源門禁**：`stone > 0` 一律 deny（紅線、沒有批准通道，工具內也再拒一次）；`medicine` 受 `guard.medicineDailyLimit` 每日上限約束並記帳。
- **tier**：`maa_fight`／`maa_copilot`／`maa_startup` = `action`；`device_tap`／`device_swipe` = `approval`（唯一直接送座標輸入的工具）。
- **真實 argv（maa-cli 0.7.8 --help 核對）**：
  - `maa fight [<stage>] --times N --medicine M --stone 0 -a <serial> -p <profile>`（位置參數；**省略 stage＝打目前/上次那關**——用來把「章節導航壞掉」和「戰鬥本體」切開診斷；不再用 `maa run fight --stage`）
  - `maa copilot <prts://id|路徑> [--formation] -a <serial> -p <profile>`；純數字 id 自動轉 `prts://<id>`；`prts://s<id>`（作業集）與舊 `maa://<id>`（透傳並標 `deprecated_format`）都接受；其他 scheme 拒絕。`--formation` 是布林開關（不吃值），
    `--support-unit-usage` 是 0–3（預設 0，只有 formation 時有效——本專案目前不傳）。
  - `maa startup <CLIENT_TYPE> -a <serial> -p <profile>`；`CLIENT_TYPE ∈ {Official, Bilibili, Txwy, YoStarEN, YoStarJP, YoStarKR}`。
    **不寫死 Txwy**：由 `ark-core.server` 推導（cn→Official、tw→Txwy、jp→YoStarJP、global→YoStarEN），
    可在 ark-maa config 用 `clientType` 覆寫（空＝自動推導）；推不出來就回明確錯誤。
    `maa_startup` 支援可選 `timeout_ms`（預設 300000，10 秒~30 分鐘）。這是 `maa_fight` 在標題畫面 StageBegin 失敗時的解法：
    先 `maa_startup` 進大廳，再 `maa_fight`。
- **profile 預檢**：執行前先 `inspectProfile` 檢查 `$MAA_CONFIG_DIR/profiles/<name>.{toml,json,yaml}`；
  找不到就回明確錯誤並提示 `maa init -n <name>`，不會跑起來才失敗。
- **打關的進階參數**（`maa_fight`）：
  - `series`：`--series` 連戰次數（-1~10；-1 關閉切換、0 自動最大、1~10 指定）
  - `drops`：`-D` 刷到指定掉落就停，格式 `itemId=數量`，多筆用逗號分隔（例 `"30012=100,30011=50"`），逐筆驗證避免注入
  - `dry_run`：`--dry-run` 只解析 argv、不連遊戲
  - `maa_copilot` 也有 `dry_run`：可在**完全不碰遊戲**的前提下驗證「作業→釘住→任務檔→maa run」整條鏈
    （實測 `maa run <任務檔> --dry-run` 仍會載入 `global/<client>`，所以連台服資源都能一起驗）
- **測試不碰真程式**：`src/ark-maa/execute.ts` 與 `src/ark-device/input.ts` 都支援注入 runner，
  測試只 spawn 專案自己的 fake fixtures（fake-maa/fake-adb），絕不執行真的 `maa-cli` fight/startup 或 `adb shell input`。
- 沒有做 `maa_closedown`（先不亂加）。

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

### 台服／日服／國際服：`--client-type` 一定要帶（2026-11-26 實測）

- `maa fight` 與 `maa copilot` 都有 `--client-type <Official|Bilibili|Txwy|YoStarEN|YoStarJP|YoStarKR>`。**不帶的話 MaaCore 只載入基礎資源、不載 `global/<client>/resource`，等於用國服模板去認你的台服畫面。**
  實測症狀：`asst.log` 從頭到尾沒有 `load resource\global\txwy\...`，卡在 `Fight@GoLastBattle`——OCR 明明讀到繁中「前往上一次作戰」（score 0.997），但比對用的字串是簡中「前往上一次作战」，於是 5 次重試後 `Fight Error`，理智一滴都沒花。補上 `--client-type Txwy` 後 1-7 兩分鐘正常打完。
- 本插件的 `maa_fight` / `maa_copilot` 會依 `ark-core` 的 `server` 自動帶（cn→Official、tw→Txwy、jp→YoStarJP、global→YoStarEN，可用 `ark-maa` config 的 `clientType` 覆寫）；`server` 推不出來時**明確報錯、不會硬跑**。手動跑 maa-cli 時請自己補這個旗標。
- profile 的 `[connection] config=` 是 **adb 連線設定名**（省略時預設 `General`），不是客戶端類型。填成 `txwy` 會讓 maa-cli 印一行 `ConfigNotFound`（連線其實照樣成功），很容易誤導排查方向。
- 另外 MAA 只認 1280×720 / 1920×1080；MuMu 15 預設 1600×900 會讓它在 7 秒內失敗，要先 `mumu-cli setting -v 0 -k resolution_mode -val tablet.1`（**不要**用 `custom`，實測會變 0×0 黑畫面）。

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

### adb 不在 PATH（MuMu 預設就是這樣）

- `ark-device` 的 `adbPath` 維持預設 `adb` 時，若 `adb` 無法啟動，會依序試 MuMu（`C:\Program Files\Netease\<MuMu 資料夾>\nx_main\adb.exe` 或 `shell\adb.exe`）與 Android SDK 的 adb（只試實際存在的檔案）。`ark_status` 的 `detail.adb_path` / `adb_tried` 會顯示實際用的路徑與試過哪些。截圖、`device_tap` / `device_swipe` 都用同一個找到的路徑。
- adb 能啟動但回報錯誤（例如 daemon 起不來）時**不換路徑**，照實回報，避免掩蓋真實錯誤。你自己填了 `adbPath` 就只用那一個。
- **maa-cli 不會自動找 adb**：若 `ark_status` 出現 `maa_cli_hint`，請在 maa-cli 的 profile（`maa dir config` 底下 `profiles\default.toml`）設 `[connection]` 的 `adb_path = 'C:\Program Files\Netease\MuMuPlayer\nx_main\adb.exe'`。Windows 路徑要用**單引號**，TOML 的雙引號會把反斜線當跳脫字元。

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

## P1：ark-guard 護欄（已實作，預設未武裝）

- **宣告式門禁（tier）**：所有 ark 工具都必須走 `registerArkTool(ctx, { module, tier }, definition)`（先宣告、後註冊；掃描測試會用 AST 擋住直接 `ctx.tools.register`）。guard 依 tier 判定：`query`/`configure` 免武裝直接放行；`action`/`approval` 未武裝一律 deny、武裝後走資源上限/熔斷（`approval` 另外回 `ask`）。作用域＝「`ark_` 前綴 或 已宣告」：域外工具放行；`ark_` 前綴但未宣告 → deny（fail-closed）。模組自報 `readOnly` 一律忽略；舊的硬編唯讀白名單只保留給「沒有 tier 的宣告」當 legacy fallback，新工具一律靠 tier。
- **`capabilities` 由 guard 決定**：`ark_status.capabilities` 只看 guard 是否武裝——載入但未武裝必須是 `query_only`，不會因為「guard 有載入」就謊報 `guarded`。
- **資源硬上限**：碎石預設 0（無批准通道）、理智藥每日上限預設 0（帳本落盤，記不到帳就不放行）、公招/抽卡列敏感工具。
- **熔斷**：連續失敗/逾時達門檻即停。
- **稽核**：`guard/startup.jsonl`（每次開機寫設定指紋）、`guard/bypass-*.jsonl`（逃生門）、`guard/approvals-*.jsonl`、`guard/notifications-*.jsonl`、`guard/medicine-ledger.json`。
- **武裝**：需要人在設定裡同時給 `armed: true` 與 `approver`（白名單只接受 `local-human`）；武裝會寫稽核並在 `ark_status` 亮旗。工具面沒有 arm 能力。
- **逃生門**：`guard.enabled=false` 或 `ARK_GUARD_DISABLED=1` 只降級成「唯讀放行」，不整體 allow，並寫稽核＋發 `critical` 通知。

> 誠實版限制：目前架構**無法**阻止「有 profile 寫入權的人」改設定自己武裝。防線是政策＋稽核（指紋比對），不是程式。P0 階段關掉 guard 只等於關掉唯讀以外的一切；進入 P2 後關掉 guard 等於放棄全部保護。

### Windows 實機已知問題（本 fork 已修）

1. **PowerShell 輸出編碼**：`PS_SCAN` / `PS_CAPTURE` 未固定 `[Console]::OutputEncoding`，中文標題出來是 `������`，嚴重時 JSON 破損 → 誤報「找不到視窗」。已強制 UTF-8。
2. **同名視窗**：`selectWindow` 遇到多個同名窗直接失敗；實機上有一隻 640×480 隱藏佔位窗。已改為優先取 `visible && client_w>=960 && client_h>=540` 那隻，篩不出唯一才報錯。
3. **`exec.ts` TDZ**：`finish()` 用到尚未宣告的 `timer`，`spawn` 同步拋錯時會 `ReferenceError` 蓋掉真正的錯誤訊息。已把 `timer` 宣告提前。
4. **未提權**：遊戲以管理員執行時，一般權限的 dsh 呼叫 `PrintWindow` 只會回 `PrintWindow returned false`（不會說原因）。**請以管理員身分啟動 dsh**，否則截圖一定失敗。
5. **工具註冊**：所有 `ark_*` 工具必須走 `registerArkTool`（宣告＋註冊成對）。`ark_configure` 若直接 `ctx.tools.register`，一載入 guard 就會被門禁 deny。

---

## 進階：單獨停用模組或手動覆寫設定

安裝 `ark-dsh` bundle 後，九個插件（`ark-core`、`ark-device`、`ark-maa`、`ark-guard`、`ark-box`、`ark-guide`、`ark-copilot`、`ark-planner`、`ark-strategy`）各自擁有獨立 `id`。若你想在自己的 profile 裡停用某個插件（例如停用 `ark-strategy`），只需在 `$DSH_HOME/profiles/<profile>/cordis.patch.yml` 加上：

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

## 測試狀態（v1.2：P1 guard + P2 A/B + L2 + 材料刷取 + P3 執行類 + L3 + ark-auto + preflight，Windows / Node 24 實測）

`npm test`：221 項 — 221 pass、0 fail、0 skip（`npm run typecheck` 綠；ark-auto 的紅線/真實 spawn 測試全部在 Windows 上實跑，fixtures 用 Node .mjs）。

- `test/ark-auto.test.ts`（21 項）：dryRun 不 spawn、未武裝 deny、紅線（stone=1）、task 白名單/拒絕未知任務、Summary 解析（stars/goal 不臆測）、背景執行/停止/逾時、工具面 7 個 ark_auto_* 且不註冊 ark_guard_*。
- `test/fight.test.ts`（3 項）與 `test/copilot.test.ts`（4 項）：client-type 推導/fail-fast、profile 預檢、copilot 任務檔+SHA-256 釘住。
- `test/preflight.test.ts`（26 項）：MMECH/MMISS/MZERO/MDATA、caps 邊界（level==cap 過、cap+1 MDATA）、合法精英化集合（1★ E1 vs 2★ E1、4★/6★ E3）、UNKNOWN_CAP 分層（key/非 key）、key_source（opers<=3／skill>0／skill_usage）、替補豁免、核心加嚴、R52/R4A/R3A、own/owned 正規化、stats 分離、工具層與原始碼掃描。

- `test/p3-startup.test.ts`（8 項）：四個 server 的 CLIENT_TYPE 推導（tw/cn/jp/global）、config.clientType 覆寫與大小寫正規化、server=unset 明確錯誤、profile 缺失提示 `maa init -n`、未武裝 `not-armed` deny、win32 拒絕、失敗如實回報 exit code/stderr、timeout_ms 上下限、argv 純函式。**只注入 fake runner。**

- `test/p3-planner.test.ts`（9 項）：record 新增/更新（保留未給欄位、recorded_at）、list 過濾、next_stage 無資料回 todo、無 material 按 sanity_cost 排序＋why、material 直接 import `box` 的 `findSubstitute()`（CN 參考、不走巢狀工具呼叫）只留 cleared+autodeploy、材料查詢失敗回 todo、交集為空誠實說明、原始碼不得出現 `ctx.tools.execute` 的掃描、tier/參數校驗。

- `test/p3-guide-bili.test.ts`（8 項）：desc 抽碼、置頂評論抽碼、去重、412 風控、-352/12002 風控、非 bilibili 主機零請求、中文標點、無碼 hint、工具層未武裝可用且 tier=query。**測試全程注入 fetcher，不打真網路。**

- `test/p3-execution.test.ts`（18 項）：未武裝時 maa_fight／maa_copilot／device_tap／device_swipe 全部 deny（`[ark-guard:not-armed]`）且 runner 零呼叫；武裝後 maa_fight 放行並組出 argv、medicine 進帳本；stone>0 deny；medicine 超上限 deny；approval 回 ask 且無 approval 服務時 fail-closed；win32 明確拒絕；copilot JSON 落地成檔、純數字 id 轉 prts://、舊 maa:// 標 deprecated_format、其他 scheme 拒絕；fight 位置參數＋`-a`/`-p`、省略 stage 不打位置參數、profile 缺失提示 `maa init -n`、`deriveRoutes` 不再 fallback `maa run`；argv 組裝與邊界；tier 契約；**preflight gate 四條**（blocked 0 spawn、可執行、skip_preflight、dry_run）。**全部注入 fake runner，不 spawn maa-cli／adb。**

- `test/p2-box-farm.test.ts`（11 項）：每理智產出排序、低樣本降權另列、apCost=0/缺關卡排除、材料解析（id/名稱/別名/歧義/找不到）、未武裝可呼叫、CN/TW data_source 與 note 一定出現、逾時/400/壞 JSON 都回 todo、快取命中不重抓＋refresh 強制重抓、只做 GET 不含使用者資料、schema 校驗。

- `test/p2-remote-guide.test.ts`（12 項）：遠端分頁掃描＋客戶端 stage 過濾、請求只帶 page/limit、`level_keyword` 直通（伺服器端篩選、一頁抓完、可與 stage 並用）、逾時／4xx／壞 JSON 三種失敗都回 todo、無命中回空並說明掃描量、快取命中不重抓、cache=false 不寫檔不堆檔、失敗不寫快取、tier=query 與 schema 校驗。**測試全程注入 fetcher，不打真網路。**
- `test/guide-box-build.test.ts`（5 項）：OperBoxInfo 取最新一筆、own 帶練度／all 只補 own=false、maa run 任務檔（client_type 由 server 推導）、失敗提示主畫面且不改 box、未武裝 deny 不 spawn。

- `test/p2-copilot.test.ts`（10 項）：copilot 三工具未武裝可呼叫、校驗不改資料、dry-run 摘要與 box 比對、JSONL/文字 log 歸因排序、缺 log 回 todo、參數 schema 校驗、原始碼不呼叫外部程序。
- `test/temp-cleanup.test.ts`（2 項）：boot 建的 dataDir 在 dispose 後消失；沙箱 TEMP 內跑一輪 boot+dispose 不留任何 ark-* 殘留。
- `test/p2-guide-box.test.ts`（9 項）：guide/box 未武裝可呼叫、缺資料回 todo、本地 JSON 檢索、guide/box 匯入整批驗證、box 查詢與重啟保留、壞格式不寫入、參數型別 schema 校驗。
- `test/p1-guard.test.ts`（30 項）：宣告式門禁、tier（query/configure 放行；action/approval 未武裝 deny）、資源上限、熔斷、稽核、逃生門降級、AST 單一入口掃描、半套狀態。
- `test/plug-and-play.test.ts`：`registerArkTool` 宣告表契約（未武裝 `capabilities=query_only`、query/configure 放行、action 與未宣告 ark 工具 fail-closed）。
- Windows 相關：`selectWindow` 佔位窗、`PS_SCAN/PS_CAPTURE` UTF-8、非管理員提示、`exec.run` 同步拋錯不踩 TDZ。
- 假 adb / 假 maa 是 `test/fixtures/*.mjs`（Node 替身，零網路、不碰真機），透過 `src/shared/command.ts` 以 `node + 腳本` spawn。

## copilot preflight 驗收（v1.2.1）

`copilot_preflight`（tier=query）與 `maa_copilot` 的預設 gate 是同一套純函式判定；驗收口徑：

- **blocked 時**：`status:"blocked"`、`attempted:false`、`argv:null`、`exit_code:null`、`timed_out:null`、`stdout_tail`/`stderr_tail:null`；`preflight:{runnable:false,reasons:[{rule,oper,elite,level,message}],stats,skipped_unknown_cap}`。**maa 不會 spawn**（注入 runner 的呼叫次數為 0），任務檔也不會寫出。
- **可執行時**：`status:"ok"`、`attempted:true`、`preflight.runnable:true`，`argv`/`exit_code` 照常。
- **逃生口**：`skip_preflight:true` 會繞過 gate 並在結果標 `skipped_preflight:true`（可追溯），此時才可能 spawn；`dry_run:true` 會先跑 preflight 但不因不可執行而拒絕（結果仍帶 `preflight.runnable:false`）。
- **測試（`test/p3-execution.test.ts` 四條）**：
  1. `P3 maa_copilot：preflight 不可執行時直接拒絕（status=blocked、attempted=false、不 spawn）` → 斷言 `maa.calls.length === 0`、`exit_code === null`、`reason` 帶人話。
  2. `P3 maa_copilot：preflight 可執行 → 照常 spawn，結果附 preflight` → `calls.length === 1`、`preflight.runnable === true`。
  3. `P3 maa_copilot：skip_preflight 逃生口可繞過，並記 skipped_preflight` → `skipped_preflight === true`、`preflight === null`。
  4. `P3 maa_copilot：dry_run 仍先 preflight，但不可執行也照跑（附 preflight 結果）` → `dry_run === true`、`preflight.runnable === false`、argv 結尾 `--dry-run`。
- **對照證據（同一個不可執行 fixture）**：舊行為／走逃生口（`skip_preflight:true`）→ `maa.calls.length === 1`（會 spawn 才失敗）；新預設 gate → `maa.calls.length === 0`（spawn 前就 blocked）。兩者都在上面的測試裡釘住。

## 更新紀錄

- **1.3.2**：補上紅線 9 硬阻擋：`ark-guard` 在戰鬥進行中（`ark-auto` 戰鬥/日常任務執行中、同步戰鬥工具、`beginOperation` 或純程式碼戰鬥 HUD 偵測器回報戰鬥中／異常 fail-closed）一律拒絕 `device_tap` / `device_swipe`，不提供 `allow_in_battle` 繞過；同時把 `device_tap` / `device_swipe` 寫死排除於 `autoApproveTools` 之外，不可自動放行。
- **1.3.1**：把 1.1.2 的 adb 自動偵測重放到 1.3.0：`ark-device` 的 adb 不在 PATH 時自動找 MuMu（`nx_main` / `shell`）與 Android SDK 的 adb，`device_tap` / `device_swipe` 也改用找到的路徑，並提示 maa-cli profile 要設 `adb_path`；`scripts/probe-maacore.py`（MaaCore 只讀探測）與 P3 橋接設計草案 `docs/p3-maacore-bridge.md`；修兩個只在 Linux/macOS 失敗的測試替身問題（`fake-adb.mjs` 寫完 stdout 立刻 `process.exit()` 會截斷 PNG；`C:\` 開頭的路徑在 POSIX 不是絕對路徑）。
- **1.3.0**：`guide_search_remote` 新增 `level_keyword`（伺服器端篩選、一頁抓完）；新增 `guide_box_build`（tier=action，一鍵 OperBox→box：maa run＋asst.log 解析＋匯入）；補 copilot preflight 驗收段。
- **1.2.1**：`own`/`owned` 別名正規化（兩欄都缺回明確錯誤，不再假 MMISS）；`maa_copilot` 預設先跑 preflight，不可執行回 `status=blocked`／`attempted=false` 且不 spawn，`skip_preflight` 逃生口會記 `skipped_preflight`；失敗訊息改成人話（實際練度＋門檻＋建議）。
- **1.2.0**：新增 `ark-copilot-preflight` 模組與 `copilot_preflight`（tier=query）——把線下驗過的 copilot 可執行性判定正式化（caps、合法精英化、核心加嚴、替補豁免、UNKNOWN_CAP 分層、key_source）。
- **1.1.1**：修正插件卸載 / dsh 結束時 maa-cli 不會停止的問題（孤兒程序）；執行類工具改為預設背景執行，並在 DSH 提供 `ctx.jobs` 時登記為背景工作（完成自動通知）；任務檔改為通過 ark-guard 授權後才寫出；新增跨平台程序樹終止測試與 GitHub Actions CI（ubuntu / macOS / Windows）。
- **1.1.0**：合併上游 feat/ark-auto-v1.1（ark-auto 7 工具、shared/runner、ark-guard GuardDenied/authorize/停止與流水線），保留本地 maa_fight/maa_copilot/maa_startup/device_tap/device_swipe 與 client-type/optional stage/series/drops/dry_run/prts://；工具共 29 個。
- 1.0.0：ark-planner Phase C、L3 guide_fetch_bili、材料刷取效率、L2 遠端作業檢索。
