# P3「AI 自己打」：MaaCore 橋接程式設計（草案）

狀態：**設計草案，尚未實作。** 依開發規則 4，P0 實機驗收通過前不寫 P3 戰鬥程式碼。
本文件與 `scripts/probe-maacore.py`（只讀探測）是 P3 的前置準備。

## 已確認的決定（2026-12-06，使用者）

| 項目 | 決定 |
|---|---|
| 解除「暫不實作 SingleStep」 | 是 |
| 暫停鍵加入動作白名單（紅線 7） | 是 |
| 直接接 MaaCore，不只靠 maa-cli | 是：獨立 Python 橋接程式，只負責戰鬥 |

## 為什麼需要

- 單步作戰要在任務執行中呼叫 `AsstSetTaskParams` 送出下一步動作（[MAA 集成文件](https://docs.maa.plus/zh-cn/protocol/integration.html)）。
- maa-cli 0.7.8 的命令列從不呼叫 `set_task_params`（只有內部 crate `crates/maa-core` 有包裝），所以只靠 maa-cli 做不到。
- MaaCore 的回調會即時送出 JSON（`TaskChainStart/Completed/Error`、`SubTask*` 等，見 [回調協議](https://docs.maa.plus/zh-cn/protocol/callback-schema.html)），可取代目前解析英文摘要的做法。
- `AsstGetImage` 回傳 MaaCore 最後一張截圖（PNG），AI 看到的畫面和 MAA 操作的是同一張。

## 架構

```
dsh ── ark-auto / ark-strategy（決策、ark-guard 授權）
          │  JSON lines（stdin/stdout）
          ▼
   ark-maacore-bridge（Python 子程序，ark-dsh 自己的 MIT 程式碼）
          │  ctypes，依 include/AsstCaller.h 的公開 C 介面
          ▼
   MaaCore（maa-cli 已安裝的那份：maa dir library / resource）
          │  ADB
          ▼
   MuMu（台服）
```

- **只用於戰鬥。** 日常任務（StartUp、Fight 刷圖、基建、公招、獎勵）繼續走 maa-cli。
- **當機隔離。** MaaCore 是 C++ 程式庫，載在獨立子程序中；崩潰只會讓橋接程式結束，ark-auto 判定「結果不明」並熔斷（紅線 10），不會拖垮 dsh。
- **終止。** 沿用 v1.1.1 的 `killTreeNow`，卸載或 dsh 結束時同步殺掉整棵子程序樹。
- **互斥。** 橋接程式與 maa-cli 共用 ark-auto 的 inflight 鎖，同時只有一方控制模擬器。

## 橋接協議（白名單）

ark-dsh → 橋接程式，每行一個 JSON。除下表外一律回 `{"ok":false,"error":"denied"}`。

| op | 對應 MaaCore | 說明 |
|---|---|---|
| `hello` | `AsstGetVersion` | 回報版本；與 maa-cli 的 MaaCore 版本不符就拒絕啟動 |
| `connect` | `AsstAsyncConnect`（block） | 只接受設定檔裡的 ADB 位址 |
| `screenshot` | `AsstAsyncScreencap` + `AsstGetImage` | 只讀 |
| `single_step.stage` | `AsstAppendTask("SingleStep", {type:"stage"})` | 關卡名必須是 ark-guard 已授權的那一關 |
| `single_step.start` | `AsstSetTaskParams` | 開始戰鬥 |
| `single_step.action` | `AsstSetTaskParams` | 只允許戰鬥協議中的 Deploy / Skill / Retreat / SpeedUp / BulletTime / SkillUsage / Output；**Click / Swipe 不開放** |
| `stop` | `AsstStop` | 任何時候可用 |

橋接程式 → ark-dsh：MaaCore 回調原樣轉發（`{"event":"callback","msg":...,"details":...}`），外加 `{"event":"exit"}`。

## 暫停鍵（紅線 7 的授權例外）

MaaCore 有實例選項 `DeploymentWithPause`（枚舉值 3，`"1"`/`"0"`），會讓抄作業、肉鴿、保全在「暫停狀態下部署幹員」（[AsstTypes.h](https://github.com/MaaAssistantArknights/MaaAssistantArknights/blob/dev-v2/src/MaaCore/Common/AsstTypes.h)、[集成文件 AsstSetInstanceOption](https://docs.maa.plus/zh-cn/protocol/integration.html)）。maa-cli 也有對應的 `deployment_with_pause` 設定。

優先順序：
1. **首選：用 `DeploymentWithPause=1`。** 暫停由 MaaCore 自己處理，不必開放任何自由座標的 Click，白名單最窄。
2. **備案：** 實機證明 SingleStep 不受此選項影響時，才開放「點擊暫停鈕」一個動作。座標由 MaaCore 辨識結果或固定比例座標決定，模型不能指定座標。

尚未驗證：台服是否有「暫停中部署」（App Store 台版 v18.0.01 更新說明有，巴哈文章說只有陸服；以實機為準）；`DeploymentWithPause` 是否作用於 SingleStep。

## 紅線對照

| 紅線 | 做法 |
|---|---|
| 1、2 | 每個戰鬥 op 先經 `ark-guard`；ark-guard 未載入時橋接程式不啟動 |
| 3、4 | 橋接程式沒有任何理智、碎石、抽卡、商店相關 op |
| 5 | 橋接程式是 ark-dsh 自己的程式碼，不是外部作業；外部作業仍只當資料 |
| 7 | 見上方白名單；Click/Swipe 不開放 |
| 9 | 戰鬥只走 SingleStep，不用 device_tap / device_swipe |
| 10 | 回調出現 `InternalError`、`InitFailed`、連線中斷、全黑截圖 → 停止 → 截圖 → 通知 → 等人工 |
| 結果真實性 | 只有回調 + 結算畫面證據才記通關；子程序結束不等於通關 |

## 授權

MAA 是 AGPL-3.0。橋接程式**不複製** MAA 的 `asst.py`，只依 `AsstCaller.h` 的函式簽名自己寫 ctypes 綁定；MaaCore 本身由使用者透過 maa-cli 安裝，不隨 ark-dsh 散布。

## 前置驗收（P0 通過後、P3 開工前）

1. `npm run p0`（既有 P0 實機驗收）全部通過。
2. `python scripts/probe-maacore.py --adb-serial 127.0.0.1:16384` 的 `ok` 為 `true`：
   MaaCore 可載入、版本與 maa-cli 一致、台服資源載入、ADB 連線、截圖非全黑、收到回調、沒有開始任何任務。
   **2026-12-06 實機通過**（Windows + MuMu + 台服）：MaaCore v6.23.1、6 層資源含 `global/txwy`、`127.0.0.1:16384` + config `General` 連線、截圖 1280×720 平均亮度 50.3、9 筆回調（ConnectionInfo ×5、ResolutionInfo、AsyncCallInfo、Destroyed）、`no_task_started: true`。
3. 實機手動確認台服戰鬥中可以「暫停後部署」。

## 已知風險

- 需要 Python 3.8 以上（Windows 從 python.org 或 `winget install Python.Python.3.12`）。
- Windows 載入 `MaaCore.dll` 可能缺 VC++ 2015–2022 x64 執行庫。
- maa-cli 的資源若用 MirrorChyan 來源，資料夾位置不同；探測報告會列出實際載入的每一層，可與 `maa -vv run` 的 `Loading resource from` 對照。
- MaaCore 升級後回調欄位可能改變（官方文件註明「可能過時」），橋接程式要鎖定版本並在升級時重新驗收。
