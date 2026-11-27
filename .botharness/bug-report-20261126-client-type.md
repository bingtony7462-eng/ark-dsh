# 上游 issue 稿：maa_fight / maa_copilot 在非國服（台服）一定失敗——argv 少了 `--client-type`

給 `bingtony7462-eng/ark-dsh` 的回報。本地修法已落在 commit `ad0ba9d`（+ README `03f4e35`）。

## 症狀

台服（`tw.txwy.and.arknights`，客戶端 Ver 37.7.41），MuMu 15 + adb `127.0.0.1:16384`，MaaCore 6.23.1，`maa_startup` 正常，但 `maa_fight 1-7` 每次都在 7 秒內失敗：

```
[Fight] 21:15:59 - 21:16:07 (7s) Error
Error: Some error occurred during running task!
```

`asst.log` 的關鍵證據（`%APPDATA%\loong\maa\data\debug\asst.log`）：

1. 整支 log **0 次** `load resource\global\txwy\resource\...`——MaaCore 只載了基礎（國服）資源；
2. 卡在 `Fight@GoLastBattle@QuickSwitch@ToTerminal@Entry` 連 5 次重試：
   ```
   asst::WordOcr [{ text: 前往上一次作戰, rect: [ 50 (966), 51 (530), 133, 22 ], score: 0.997783 }, ...]
   ```
   OCR 明明讀到繁中「前往上一次作戰」（0.997），但比對用的字串是 `tasks.json` 的簡中「前往上一次作战」，於是永不匹配 → `SubTaskError` → `Fight Error`。理智一滴未花（從沒進到編隊）。

對照：`maa startup Txwy`（CLIENT_TYPE 走位置參數）會有 `load resource\global\txwy\resource\template`，所以問題只在 fight / copilot 這兩個「沒有 client 參數」的子命令。

## 根因

`maa-cli 0.7.8` 的 `fight` / `copilot` 都支援 `--client-type <Official|Bilibili|Txwy|YoStarEN|YoStarJP|YoStarKR>`（`maa fight --help` 有列），但 `fight.ts` 的 `fightArgv()` 只組：

```ts
// src/ark-maa/fight.ts:22-29（上游版本）
return ['fight', input.stage, '--times', String(input.times), '--medicine', String(input.medicine), '--stone', '0', '-a', address, '-p', profile]
```

沒有 `--client-type`，而 profile 也沒有等價開關（見下）。於是所有非國服使用者（台／日／國際／B服）一按就打不動。

補充事實（都實測過）：

- profile 的 `[connection] config=` 是 **adb 連線設定名**（省略時預設 `General`），**不是**遊戲客戶端。填 `config = "txwy"` 只會讓 maa-cli 印一行
  `ERROR Failed to connect to android device, ConfigNotFound, ... "config": "txwy"`，連線其實照樣成功，很容易把人帶去查連線。
- `[instance_options] client_type = "Txwy"` 實測**不會**讓 MaaCore 載入 `global/txwy`，切換只認 CLI 的 `--client-type`。
- `maa fight --dry-run` **不驗證未知欄位**（把 `client_type` 寫成 `client_typo` 也 exit 0），不能拿它當設定檔驗證。

## 建議修法（本地已驗證）

1. `fightArgv()` 增選填 `clientType`，有值才 push `--client-type`（不給就維持上游行為）。
2. `buildFightArgs()` / `buildCopilotArgs()` 同上；`buildFightArgs` 的「省略 stage」分支也要帶。
3. 工具層由 `ark-core` 的 `server` 推導：`cn→Official`、`tw→Txwy`、`jp→YoStarJP`、`global→YoStarEN`（可加 `clientType` 覆寫）；推不出來時**明確報錯、不要硬跑**（硬跑等於用國服資源亂點）。

本地改動：`src/ark-maa/fight.ts:22-36`、`src/ark-maa/execute.ts:81-96,113-126`、`src/ark-maa/index.ts:217,274`；新增測試 `test/p3-execution.test.ts` 的「P3 client-type：fight/copilot 一定要帶」；全套 118 測試綠。

## 驗證結果

補上 `--client-type Txwy` 後同機同畫面：

```
[Fight] 21:25:28 - 21:27:11 (1m 42s) Completed
Fight 1-7 1 times, drops: 固源岩 x1, 基礎作戰記錄 x1, 聲望 x72, 赤金 x1, 龍門幣 x72
```

日誌顯示走的是代理作戰（`UsePrts` 模板命中 0.990 後被點擊 → `StartButton1` 開始行動 → `StartButton2` 開始作戰 → `EndOfAction` 結算）。連跑三次結果一致。
