/**
 * 批准記錄（可回溯）：哪個動作、誰批准、什麼時間，落在 <dataDir>/guard/approvals-YYYY-MM-DD.jsonl。
 * 只記「guard 看到的」：requested（pre-execute 回 ask）、granted（dsh 批准後真的派發）、
 * denied（沒過批准、被 dsh 拒絕）。approval_source 明寫是走 dsh 的 approval 服務，
 * 不假裝有人工簽核系統。
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
export class ApprovalAudit {
    dir;
    constructor(dir) { this.dir = dir; }
    append(record) {
        mkdirSync(this.dir, { recursive: true });
        const file = join(this.dir, `approvals-${record.ts.slice(0, 10)}.jsonl`);
        appendFileSync(file, JSON.stringify(record) + '\n');
    }
}
export class StartupTrace {
    dir;
    constructor(dir) { this.dir = dir; }
    append(record) {
        mkdirSync(this.dir, { recursive: true });
        appendFileSync(join(this.dir, 'startup.jsonl'), JSON.stringify(record) + '\n');
    }
}
/** guard 設定（穩定序列化）的 sha256 指紋。 */
export function configFingerprint(config) {
    return createHash('sha256').update(stableJson(config)).digest('hex');
}
export class BypassTrace {
    dir;
    constructor(dir) { this.dir = dir; }
    append(record) {
        mkdirSync(this.dir, { recursive: true });
        const file = join(this.dir, `bypass-${record.ts.slice(0, 10)}.jsonl`);
        appendFileSync(file, JSON.stringify(record) + '\n');
    }
}
/** 參數摘要：鍵排序後的正規化 JSON 再取 sha256 前 16 碼。 */
export function argsDigest(args) {
    const text = stableJson(args);
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
}
export function stableJson(value) {
    const walk = (v) => {
        if (Array.isArray(v))
            return v.map(walk);
        if (v && typeof v === 'object') {
            const out = {};
            for (const k of Object.keys(v).sort())
                out[k] = walk(v[k]);
            return out;
        }
        if (typeof v === 'bigint')
            return v.toString();
        if (typeof v === 'function' || typeof v === 'symbol')
            return null;
        return v;
    };
    try {
        return JSON.stringify(walk(value));
    }
    catch {
        return '"[unserializable]"';
    }
}
