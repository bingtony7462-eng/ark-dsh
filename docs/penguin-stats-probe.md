# 企鵝物流（penguin-stats.io）材料掉落統計探測紀錄

- 探測日期：2026-11-24（Asia/Hong_Kong）
- 腳本：`scripts/probe-penguin-stats.mjs`（只做 GET、可重複執行、輸出 JSON）
- 用途：`box_find_substitute`（材料刷取效率）的資料來源。
- 結論：**只有 CN / US / JP / KR；`server=TW` → 400。台服沒有企鵝物流統計。**
  因此工具用 CN 當參考值，並在輸出固定標示 `data_source:{server:'CN', proxy_for:'TW'}` 與
  `note: "台服沒有企鵝物流統計；本結果是以 CN 資料推算的參考值，換池/版本落差可能不準"`。

## 實測結果

| 請求 | 結果 |
|---|---|
| `GET /PenguinStats/api/v2/items` | 200，`application/json`，71,928 bytes，155 筆 |
| `GET /PenguinStats/api/v2/stages?server=CN` | 200，1,329,989 bytes，1,640 關 |
| `GET /PenguinStats/api/v2/result/matrix?server=CN&show_closed_zones=false` | 200，1,010,442 bytes，matrix 8,102 筆 |
| `GET /PenguinStats/api/v2/result/matrix?server=TW&show_closed_zones=false` | **400**（見下） |

回應標頭未見 `x-ratelimit-*` / `retry-after`；`server: cloudflare`。

### 形狀

`items[]`：

```json
{"itemId":"2001","name":"基础作战记录","name_i18n":{"en":"Drill Battle Record","ja":"入門作戦記録","ko":"기초작전기록","zh":"基础作战记录"},"existence":{"CN":{"exist":true},"JP":{"exist":true},"KR":{"exist":true},"US":{"exist":true}},"itemType":"CARD_EXP","rarity":1,"alias":["..."]}
```

`stages[]`（節錄欄位）：

```json
{"stageId":"...","zoneId":"...","stageType":"...","code":"1-7","code_i18n":{...},"apCost":6,"existence":{...},"dropInfos":[...]}
```

`matrix`：

```json
{"matrix":[{"stageId":"act18d0_07_perm","itemId":"30051","times":2578,"quantity":896,"stdDev":0.4762,"start":1620244800000,"end":null}]}
```

`server=TW` 的 400 回應：

```json
{"code":"INVALID_REQUEST","message":"invalid request: some or all request parameters are invalid",
 "violations":[{"field":"request.Server","violation":"arkserver","message":"Server must be one of [CN US JP KR]"}]}
```

## 演算法（工具內）

- 每理智產出 = `(quantity / times) / apCost`
  - `times`、`quantity` 取自 matrix；`apCost` 取自 stages（同一個 `stageId`）。
  - 同一關若有多筆 row，先彙總（times/quantity 相加，stdDev 取最大值）。
  - `apCost <= 0` 或 `times <= 0` 或 stages 找不到該關卡 → 列入 `excluded` 並寫原因。
- 樣本門檻：`times < min_samples`（預設 300）→ 標 `sample_insufficient:true` 並放到 `low_confidence`，
  不參與主排名（避免 3 筆樣本衝第一）。
- 可選 `quantity`：附 `sanity_for_quantity = ceil(quantity / per_sanity_yield)` 估算需要多少理智。
- 排序：主排名（樣本足夠）按每理智產出 desc，其次 times desc；低樣本另列同樣排序。

## 快取

- items / stages / matrix 三份回應合計 ~2.4 MB → 一律快取到 `<dataDir>/box/penguin/{items,stages,matrix}.json`。
- TTL 12 小時；`refresh: true` 忽略快取強制重抓；快取檔含 `meta.fetched_at`，輸出會帶 `data_source.fetched_at`。

## 重跑

```bash
node scripts/probe-penguin-stats.mjs
node scripts/probe-penguin-stats.mjs --out probe.json
```
