# B 站 L3 探測事實（guide_fetch_bili）

- 日期：2026-11-26
- 來源：使用者實測（從 maa-cli 0.7.8 二進位字串與實際 API 請求取得）；本專案**沒有**另外重探，照這份事實實作。
- 對應工具：`guide_fetch_bili`（tier=query，`src/ark-guide/bili.ts`）

## 1. 端點與 UA（重點：兩支端點的 UA 要求相反）

| 用途 | 請求 | UA | 實測結果 |
|---|---|---|---|
| 影片資訊 | `GET https://api.bilibili.com/x/web-interface/view?bvid=<BV>` 或 `?aid=<aid>` | **不要自訂 User-Agent**（Node fetch 預設） | 預設 UA → 200 / `code:0`；換成 Chrome UA → **412** |
| 置頂評論 | `GET https://api.bilibili.com/x/v2/reply/main?type=1&oid=<aid>&mode=3` | **要帶瀏覽器 UA**（例：`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36`） | 預設 UA → `code:-352`；瀏覽器 UA → `code:0` |

- 實作：`src/ark-guide/bili.ts` 的 `view` 請求只帶 `accept: application/json`；`reply` 請求額外帶 `user-agent: BILI_BROWSER_UA`。
- 不要「統一 UA」——兩支端點需求相反，統一會讓其中一支失敗。

## 2. 回應形狀與樣本

`view`：

```json
{ "code": 0, "data": { "bvid": "BV1Ac411U7d4", "aid": 31061, "title": "…", "owner": { "name": "…" }, "pubdate": 1700000000, "desc": "…作业代码：maa://31061…" } }
```

`reply/main`：

```json
{
  "code": 0,
  "data": {
    "top_replies": [
      { "member": { "top": true, "uname": "…" }, "content": { "message": "…maa://31061…" } }
    ],
    "upper": { "top": { "member": { "uname": "…" }, "content": { "message": "…" } } }
  }
}
```

- 樣本 `BV1Ac411U7d4`：`desc` 有 `作业代码：maa://31061`；置頂評論也有 `maa://31061`。
- `maa-cli 0.7.8` 起建議用 `prts://`（`prts://<id>` / `prts://s<id>`），所以抽取時 `prts://` 與 `maa://` 兩種都收。

## 3. 風控

| 觸發 | 處理 |
|---|---|
| HTTP **412** | `ok:false` + `risk_control:{endpoint,status:412,...}` + hint（稍後重試或直接貼簡介文字） |
| `code:-352` | 同上（`risk_control.code=-352`） |
| `code:12002` | 同上（`risk_control.code=12002`） |

- 不拋錯；`fetches` 會列出實際打過的 URL 與 status，方便判斷卡在哪一支。
- 若 `view` 成功、`reply` 被風控：仍回傳已從 `desc` 抽到的碼，但整體 `ok:false` 並標 `risk_control.endpoint='reply'`。

## 4. 安全邊界

- **只允許 `api.bilibili.com`**：輸入解析出 BV/av 後由程式自己組 URL，不接受任意 host（防 SSRF）。
- 輸入只接受：`BV` + 10 碼、`av<數字>`、純數字、`bilibili.com` / `www.bilibili.com` / `m.bilibili.com` 的 `/video/…` 連結。
- 其他主機、`ftp://`、未知字串 → 直接拒絕，**一次 fetch 都不發**。
- 不帶 cookie、不送使用者資料、`redirect:'error'` 不跟隨轉址。
- 逾時 8 秒（可用 `timeoutMs` 覆寫，夾 1~30 秒）。

## 5. 抽取規則

`/(?:prts|maa):\/\/[^\s，。；、）)]+/g`，並去掉尾端 ASCII 標點（`. , ; : ! ? ' "` 與右括號）。

- `作業代碼：maa://31061。` → `maa://31061`
- `（maa://31061）` → `maa://31061`
- 同一個碼在 desc 與置頂都出現 → 去重，保留 `source:'desc'`（desc 優先）。

## 6. 如何重跑（需要網路；不是測試）

```bash
node -e "fetch('https://api.bilibili.com/x/web-interface/view?bvid=BV1Ac411U7d4').then(r=>r.text()).then(t=>console.log(t.slice(0,300)))"
# 第二支要帶瀏覽器 UA：
node -e "fetch('https://api.bilibili.com/x/v2/reply/main?type=1&oid=31061&mode=3',{headers:{'user-agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/126.0 Safari/537.36'}}).then(r=>r.text()).then(t=>console.log(t.slice(0,300)))"
```
