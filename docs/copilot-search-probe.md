# MAA 作業站（copilot）「按關卡搜尋」端點探測紀錄

- 探測日期：2026-11-24（Asia/Hong_Kong，20:2x）
- 探測腳本：`scripts/probe-copilot-search.mjs`、`scripts/probe-copilot-query-params.mjs`（只做 GET、可重複執行、輸出 JSON）
- 目的：確認 prts 作業站有沒有「按關卡搜作業」的**結構化**端點；沒有的話不要臆造。
- 結論先講：**沒有伺服器端關卡篩選**。唯一可用的是分頁列出全部作業的 `GET /copilot/query`，關卡過濾必須在客戶端做。
  因此本專案採「分頁掃描 + 客戶端過濾 + 本地快取」，並在工具輸出明講「只掃了最近 N 筆」。

---

## 1. 站台與基本資訊

```
GET https://prts.maa.plus/
200, content-type: application/json
{"statusCode":200,"message":"Maa Copilot Server is Running","data":null}
```

`server: WAFPRO`；**沒有任何 rate-limit 相關標頭**（回應中未出現 `x-ratelimit-*` / `retry-after`）。

## 2. 可用端點：`GET /copilot/query`

```
GET https://prts.maa.plus/copilot/query?page=1&limit=2
200, content-type: application/json, ~2299 bytes
```

回應結構（節錄；`content` 是「JSON 字串」，要再 parse 一次才是作業本體）：

```json
{
  "status_code": 200,
  "data": {
    "has_next": true,
    "page": 1,
    "total": 45070,
    "data": [
      {
        "id": 110861, "type": "PRTS",
        "upload_time": "2026-11-24T19:34:44",
        "uploader_id": "41234", "uploader": "h4231", "views": 16,
        "hot_score": 0.0, "available": true,
        "rating_level": 10, "rating_ratio": 1.0, "rating_type": 0,
        "content": "{\"version\":3,\"minimum_required\":\"v6.0.0\",\"doc\":{\"title\":\"雪山降临1101 - OS-EX-8 - 以人的名\"},\"stage_name\":\"act46side_ex08\",...}"
      }
    ]
  }
}
```

`content` parse 後是標準 Copilot 作業（`version / minimum_required / doc / stage_name / opers / actions / groups`），
但注意：這份端點回傳的 item 沒有直接把 `stage_name` 放在外層，**一定要 parse `content`**。

## 3. 參數行為（實測，全部 GET）

| 請求 | status | total | page | 第一筆 stage_name |
|---|---|---|---|---|
| `/copilot/query`（無參數） | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?page=1&limit=5` | 200 | 45070 | 1 | act46side_ex08（回 5 筆） |
| `/copilot/query?stage=1-7` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?level=1-7` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?keyword=1-7` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?query=1-7` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?stage=NOT-A-STAGE-999` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?level_keyword=1-7` | 200 | 45070 | 1 | act46side_ex08 |
| `/copilot/query?page=2&limit=5` | 200 | 45070 | 2 | act46side_ex03（分頁有效） |
| `/copilot/query?limit=500` | 200 | 45070 | 1 | act46side_ex08（回 500 筆） |

- `page` / `limit` 有效（回傳頁碼與筆數會變）。
- `stage` / `level` / `keyword` / `query` / `level_keyword` **全部被忽略**：total 永遠 45070、第一頁永遠同一批（依上傳時間新→舊）。
- 沒有觀察到 rate-limit 標頭，但這不等於沒有隱形限流；工具端會用保守的 `max_pages`。

## 4. 其他候選（實測，皆不可用）

| 請求 | 結果 |
|---|---|
| `POST /copilot/query`（body `{page, limit}`） | 200 包裝內 `{"status_code":405,"message":"请求方法不正确:Request method 'POST' is not supported"}` |
| `GET /copilot/search?keyword=1-7` | 401 `Full authentication is required to access this resource` |
| `GET /copilot/list?page=1` | 401 同上 |
| `GET /copilot/get?copilot_id=1` | 404 `请求资源 copilot/get 不存在` |
| `GET /copilot/get/1` | 200 包裝內 `{"status_code":404,"message":"作业不存在"}`（單筆取用的路徑存在，但這裡不是搜尋接口） |

→ 站上沒有公開的關卡搜尋 API；401 的端點需要登入，本專案**不去碰**登入流程。

## 5. 因此的實作決策

1. **不臆造**：不假設 `stage=` 會被過濾（實測被忽略），也不使用需要登入的端點。
2. 新增工具 **`guide_search_remote`**（tier=query，獨立工具而非 `guide_search` 的 `remote:true`：
   本地檢索必須保持零網路、可離線、結果確定；遠端是不同資料來源與失敗模式，分開比較誠實也比較好測）。
3. 遠端查詢只做：`GET /copilot/query?page=N&limit=pageSize`，逐頁掃到命中數夠了或達 `max_pages` 上限為止，
   然後在客戶端用 `content.stage_name`（可選再用 keyword 比對 title/uploader）過濾。
4. 輸出必帶誠實欄位：`scanned`（實際掃了幾頁/幾筆）、`total_available`（站上總數）、
   `note`（站方無關卡篩選、只掃最近 N 筆）。
5. 結果可寫入本地 `dataDir/guides/remote-<hash>.json`（覆寫同一檔、有 TTL），之後 `guide_search` 可離線檢索；
   不送 box/log 等使用者資料出去（請求只帶 `page` / `limit`）。
6. 任何失敗（逾時 8s、非 200、壞 JSON）都回 `{ ok:false, todo:true, reason }`，不吞錯、不編資料。

## 6. 如何重跑

```bash
node scripts/probe-copilot-search.mjs --site prts.maa.plus
node scripts/probe-copilot-query-params.mjs
# 需要完整 JSON 時：
node scripts/probe-copilot-query-params.mjs > probe.json
```
