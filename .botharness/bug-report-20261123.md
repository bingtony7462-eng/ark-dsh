# Windows 實機上 ark_status 抓不到遊戲視窗（4 個 bug，附檔案行號）

環境：Windows 11 x64、Node 24.21、dsh 桌面版、`maa-cli 0.7.8` + `MaaCore 6.23.0`、遊戲是台服官方 PC 客戶端（`D:\Arknights_TC\Arknights.exe`，視窗標題「明日方舟」）。版本 v0.1.1（d0e25fe）。

---

## 1. PowerShell 輸出編碼：中文標題變亂碼（`src/ark-device/win32.ts`，`PS_SCAN` L56-75、`PS_CAPTURE` L78-96）

`PS_SCAN` 最後用 `ConvertTo-Json ... | ...` 寫到 stdout，Node 端用 `r.stdout.toString('utf8')` 解（L129）。

但 PowerShell 5.1 把結果寫進管線時用的是主控台 OEM 碼頁（繁中機器 950、英文機器 437），不是 UTF-8。所以「明日方舟」出去是 Big5 位元組，進來被當 UTF-8 硬解。

實際症狀：

- `ark_status` 的 `device.backends.win32.detail.candidates[].title` 是 `������`
- 輕則日誌與錯誤訊息不可讀；重則位元組裡出現 `\` 之類字元把 JSON 撐破，`scan()` 的 catch 直接回「PowerShell 輸出不是 JSON」（L132）——對外看起來就是「找不到視窗」，完全查不到真正原因

修法（已在本地 fork 驗證）：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
```

放在 `PS_SCAN`、`PS_CAPTURE` 的最前面。註：環境變數 inbound 沒問題（Windows 走 UTF-16），壞的只有 stdout。

---

## 2. 同名視窗直接放棄，且建議的解法無效（`selectWindow`，L104-113）

```ts
if (c.length > 1) return { window: null, error: `找到 ${c.length} 個同名視窗，請在設定 win32.processName 指定執行檔` }
```

實機就是兩隻叫「明日方舟」的頂層窗：一隻是遊戲，一隻是 640×480 的隱藏佔位窗。它不挑，直接失敗。

而且它建議的 `processName` 在這裡無效：

- 兩隻窗是**同一個 process**，`processName` 濾不掉任何一隻；
- `PS_SCAN` L69 用 `Get-Process -Id $procId` 拿 process 名，但遊戲被 ACE 提權、dsh 非管理員時這個呼叫會 Access denied，被 `try {} catch {}` 吞掉 → `process = null` → `c.filter(w => w.process === want)` 把所有候選濾光，錯誤訊息卻還叫你去設 `processName`（自相矛盾）。

修法（已在本地 fork 驗證）：多候選時先篩 `visible && client_w >= 960 && client_h >= 540`，篩出唯一才用；仍然多於一個才報錯。

---

## 3. `src/shared/exec.ts` 的 TDZ：錯誤處理自己先炸（L29-37）

```ts
const finish = (r) => { if (!settled) { settled = true; clearTimeout(timer); resolve(r) } }
let child
try {
  child = spawn(bin, args, { ... })
} catch (e) {
  finish({ ok: false, ..., error: String(e) })   // ← 這行時 timer 還沒宣告
  return
}
const timer = setTimeout(...)                    // ← 宣告在這裡
```

`spawn` 同步拋錯（呼叫端把 bin / args / opts 型別傳壞）時，`finish` 會存取尚未初始化的 `timer`：

```
ReferenceError: Cannot access 'timer' before initialization
```

不是回報「指令叫不起來」，是整個 promise 炸掉，原本要給人的錯誤訊息被吃掉。預編譯 `lib/shared/exec.js` 同樣有這個問題。

修法：`let timer: NodeJS.Timeout | undefined` 提到 `finish` 之前宣告，賦值仍在後面（`clearTimeout(undefined)` 是 no-op）。

---

## 4. `ark_configure` 沒進宣告表，會被 ark-guard 自己的門禁擋掉（`src/ark-core/index.ts`）

它用 `ctx.tools.register(...)` 直接註冊，沒走宣告流程。而 guard 的門禁規則是：

- 作用域＝「`ark_` 前綴 或 已宣告」
- `ark_` 前綴但未宣告 → deny（fail-closed）

所以 guard 一載入，這個「只改本機 SQLite 設定、完全不碰遊戲」的工具會被 deny。建議改成跟其他工具同一入口（先宣告、後註冊成對），並把 `ark_configure` 加入 guard 的「免武裝」白名單。

---

## 補充（不是 bug，但會誤導人）

`probe()` 已經掃到 `is_admin`（L141），但截圖失敗時只回「PrintWindow returned false」（L166），沒有拿 `is_admin` 給結論。非管理員呼叫 `PrintWindow` 對 ACE 提權窗一定回 false——現在看起來像「畫面全黑/遊戲壞了」，其實是 dsh 自己沒提權。建議在 `!scan.is_admin` 時直接回「需要以管理員身分執行 dsh」。

---

以上 1-3 已在本地 fork 修好並通過 55 個測試（含 `npm run typecheck`），4 也一併改了；需要 PR 的話可以只挑這幾個檔案出來。
