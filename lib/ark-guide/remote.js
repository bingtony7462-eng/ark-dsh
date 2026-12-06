/**
 * L2 遠端作業檢索（prts.maa.plus / Maa Copilot Server）。
 *
 * 探測結論（2026-11-24，見 docs/copilot-search-probe.md）：
 *   - 唯一可用的是 `GET /copilot/query?page=N&limit=M`：分頁列出全部作業（total 45070）。
 *   - `stage` / `level` / `keyword` / `query` 等參數**全部被忽略**；站方沒有伺服器端關卡篩選。
 *   - `POST /copilot/query` → status_code 405；`/copilot/search`、`/copilot/list` → 401（需登入）。
 * 因此這裡做「分頁掃描 + 客戶端過濾」，並在輸出明講只掃了最近 N 筆；不臆造搜尋端點、不碰登入。
 *
 * 測試注入：`REMOTE_OVERRIDES.fetch`（測試不得打真網路）。
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDE_FORMAT } from "./library.js";
export const COPILOT_BASE_URL = 'https://prts.maa.plus';
export const REMOTE_TIMEOUT_MS = 8000;
export const DEFAULT_MAX_PAGES = 4;
export const DEFAULT_PAGE_SIZE = 50;
export const REMOTE_OVERRIDES = {};
const norm = (s) => s.trim().toLowerCase();
function asNumber(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
}
function parseItem(raw) {
    if (!raw || typeof raw !== 'object')
        return null;
    const item = raw;
    const id = asNumber(item.id);
    if (id === null)
        return null;
    let content = null;
    if (typeof item.content === 'string') {
        try {
            const parsed = JSON.parse(item.content);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
                content = parsed;
        }
        catch {
            content = null;
        }
    }
    const stageName = typeof content?.stage_name === 'string' ? content.stage_name : '';
    const doc = content && typeof content.doc === 'object' && content.doc !== null ? content.doc : {};
    const opers = Array.isArray(content?.opers)
        ? content.opers.map(o => (typeof o?.name === 'string' ? o.name : '')).filter(Boolean)
        : [];
    return {
        id,
        stage_name: stageName,
        title: typeof doc.title === 'string' ? doc.title : null,
        uploader: typeof item.uploader === 'string' ? item.uploader : null,
        views: asNumber(item.views),
        upload_time: typeof item.upload_time === 'string' ? item.upload_time : null,
        opers,
        actions: Array.isArray(content?.actions) ? content.actions.length : null,
    };
}
/** 掃描分頁並在客戶端過濾；任何失敗都回 ok:false/todo:true（不吞錯、不編資料）。 */
export async function searchRemoteGuides(opts) {
    const base = (opts.base ?? COPILOT_BASE_URL).replace(/\/$/, '');
    const endpoint = `${base}/copilot/query`;
    const stage = (opts.stage ?? '').trim();
    const keyword = opts.keyword?.trim() || null;
    const levelKeyword = opts.levelKeyword?.trim() || null;
    const hasLevelFilter = levelKeyword !== null;
    // 有 level_keyword 時站方已伺服器端篩選：一頁就足以拿全部命中（仍保留 max_pages 上限給人覆寫）。
    const limit = hasLevelFilter
        ? Math.max(1, Math.min(200, Math.trunc(opts.limit ?? 200)))
        : Math.max(1, Math.min(50, Math.trunc(opts.limit ?? 20)));
    const maxPages = Math.max(1, Math.min(20, Math.trunc(opts.maxPages ?? (hasLevelFilter ? 1 : DEFAULT_MAX_PAGES))));
    const pageSize = Math.max(1, Math.min(100, Math.trunc(opts.pageSize ?? (hasLevelFilter ? 100 : DEFAULT_PAGE_SIZE))));
    const timeoutMs = Math.max(1000, Math.min(30_000, Math.trunc(opts.timeoutMs ?? REMOTE_TIMEOUT_MS)));
    const fetcher = opts.fetcher ?? REMOTE_OVERRIDES.fetch ?? ((url, init) => fetch(url, init));
    const fetchedAt = new Date().toISOString();
    const baseResult = { endpoint, stage, keyword, level_keyword: levelKeyword, matches: [], total_available: null, fetched_at: fetchedAt };
    if (!stage && !hasLevelFilter) {
        return { ok: false, todo: false, reason: '請給 stage（例如 "1-7"）或 level_keyword（例如 "easy_13-19"）；站方沒有全站搜尋', ...baseResult, scanned: { pages: 0, items: 0, stopped_by: 'pages' }, note: null };
    }
    const matches = [];
    let pages = 0;
    let items = 0;
    let total = null;
    let stoppedBy = 'pages';
    for (let page = 1; page <= maxPages; page++) {
        const url = `${endpoint}?page=${page}&limit=${pageSize}${levelKeyword ? `&level_keyword=${encodeURIComponent(levelKeyword)}` : ''}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let text;
        try {
            const res = await fetcher(url, { headers: { accept: 'application/json', 'user-agent': 'ark-dsh-remote-guide/0.1' }, signal: controller.signal });
            if (!res.ok || res.status !== 200) {
                return { ok: false, todo: true, reason: `作業站回應 HTTP ${res.status}（${endpoint}）；請稍後再試或先用本地作業庫`, ...baseResult, scanned: { pages, items, stopped_by: stoppedBy }, note: null };
            }
            text = await res.text();
        }
        catch (e) {
            const aborted = e?.name === 'AbortError';
            return { ok: false, todo: true, reason: aborted ? `作業站請求逾時（${timeoutMs}ms）：${endpoint}` : `作業站連線失敗：${e.message}`, ...baseResult, scanned: { pages, items, stopped_by: stoppedBy }, note: null };
        }
        finally {
            clearTimeout(timer);
        }
        let json;
        try {
            json = JSON.parse(text);
        }
        catch {
            return { ok: false, todo: true, reason: `作業站回應不是 JSON（${endpoint}，${Buffer.byteLength(text)} bytes）`, ...baseResult, scanned: { pages, items, stopped_by: stoppedBy }, note: null };
        }
        const envelope = json;
        if (asNumber(envelope.status_code) !== 200 || !envelope.data || typeof envelope.data !== 'object') {
            return { ok: false, todo: true, reason: `作業站回應格式不符（status_code=${String(envelope.status_code)}）`, ...baseResult, scanned: { pages, items, stopped_by: stoppedBy }, note: null };
        }
        const data = envelope.data;
        total = asNumber(data.total) ?? total;
        const list = Array.isArray(data.data) ? data.data : [];
        pages += 1;
        for (const raw of list) {
            items += 1;
            const item = parseItem(raw);
            if (!item)
                continue;
            if (stage && norm(item.stage_name) !== norm(stage))
                continue;
            if (keyword) {
                const hay = [item.title ?? '', item.stage_name, item.uploader ?? ''].join(' ').toLowerCase();
                if (!hay.includes(keyword.toLowerCase()))
                    continue;
            }
            matches.push(item);
            if (matches.length >= limit) {
                stoppedBy = 'limit';
                break;
            }
        }
        if (matches.length >= limit)
            break;
        if (items === 0 || list.length < pageSize) {
            stoppedBy = 'no_more';
            break;
        }
        if (data.has_next === false) {
            stoppedBy = 'no_more';
            break;
        }
    }
    return {
        ok: true,
        todo: false,
        reason: null,
        ...baseResult,
        matches,
        total_available: total,
        scanned: { pages, items, stopped_by: stoppedBy },
        note: levelKeyword
            ? `站方已用 level_keyword=${levelKeyword} 做伺服器端篩選；本次抓了 ${pages} 頁 / ${items} 筆（全站 ${total ?? '?'} 筆）${stage ? `，再於客戶端用 stage_name=${stage} 過濾` : ''}。`
            : `站方沒有關卡篩選端點（stage 參數會被忽略）；本結果只掃了最近 ${pages} 頁 / ${items} 筆（全站 ${total ?? '?'} 筆），沒有命中的舊作業不會出現。`,
    };
}
export function cacheFileName(stage, keyword, levelKeyword = null) {
    const slugBase = `${stage.trim()}${levelKeyword ? `-${levelKeyword.trim()}` : ''}`;
    const slug = slugBase.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'stage';
    const hash = createHash('sha1').update(`${stage.trim()}|${keyword ?? ''}|${levelKeyword ?? ''}`).digest('hex').slice(0, 8);
    return `remote-${slug}-${hash}.json`;
}
export function toGuideEntries(result) {
    return result.matches.map(m => ({
        id: `remote-${m.id}`,
        stage: m.stage_name,
        title: m.title,
        operators: m.opers,
        tags: ['remote', 'copilot'],
        author: m.uploader,
        url: null,
        source: result.endpoint,
        note: m.upload_time ? `上傳於 ${m.upload_time}` : null,
    }));
}
export function writeRemoteCache(dir, fileName, result, entries) {
    mkdirSync(dir, { recursive: true });
    const target = join(dir, fileName);
    const tmp = `${target}.tmp`;
    const payload = {
        format: GUIDE_FORMAT,
        entries,
        meta: {
            endpoint: result.endpoint,
            stage: result.stage,
            keyword: result.keyword,
            level_keyword: result.level_keyword,
            fetched_at: result.fetched_at,
            scanned: result.scanned,
            total_available: result.total_available,
            matches: result.matches,
        },
    };
    writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n');
    renameSync(tmp, target);
    return target;
}
export function readRemoteCache(file, ttlMs, now = Date.now()) {
    if (ttlMs <= 0)
        return null;
    try {
        const parsed = JSON.parse(readFileSync(file, 'utf8'));
        if (!parsed || parsed.format !== GUIDE_FORMAT || !parsed.meta || typeof parsed.meta.fetched_at !== 'string')
            return null;
        const fetched = Date.parse(parsed.meta.fetched_at);
        if (!Number.isFinite(fetched) || now - fetched > ttlMs)
            return null;
        return { meta: parsed.meta, entries: Array.isArray(parsed.entries) ? parsed.entries : [] };
    }
    catch {
        return null;
    }
}
