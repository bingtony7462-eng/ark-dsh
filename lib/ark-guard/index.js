/**
 * ark-guard：P1 護欄。資源硬上限（碎石恆 0、理智藥每日上限）、熔斷、權限門禁、通知。
 *
 * 四件事在這裡被程式擋死，不靠呼叫方自律：
 * 1. 宣告式門禁（只鎖 ark 自己註冊的工具）：只認 ark-core 的宣告表（registerArkTool 寫入 name/source/tier）。
 *    域外工具（未宣告且非 ark 前綴）不歸 guard 管；ark 前綴但漏宣告 → fail-closed deny；
 *    tier=query/configure 免武裝直接放行；tier=action/approval 未武裝 deny、武裝後走門禁（approval 另外回 ask）。
 *    舊的硬編唯讀白名單只留作「沒有 tier 的宣告」的 legacy fallback，新工具一律靠 tier。
 * 2. 碎石：任何已宣告的非唯讀工具帶 stone > 0 一律 deny，沒有批准通道（紅線）。
 * 3. 理智藥：每日帳本落盤，超過上限直接 deny，且記不到帳就不放行。
 * 4. 權限門禁：敏感操作走 dsh 的 tools/pre-execute waterfall 回 'ask'；沒有 approval 服務時
 *    dsh 本身 fail-closed（P0 README 已證實），guard 只負責發出 ask 與留下批准記錄。
 *
 * 階段紀律：guard 預設「未武裝」（armed=false 或 approver 不在白名單），所有執行類工具一律 deny，
 * ark_status 的 capabilities 仍是 query_only。武裝要人在設定裡同時給 armed 與 approver=local-human。
 */
import { Service } from '@deepseek-ai/cordis';
import z from '@deepseek-ai/schemastery';
import { join } from 'node:path';
import { CircuitBreaker } from "./breaker.js";
import { APPROVER_WHITELIST, ARK_TOOL_PREFIX, BATTLE_TOOLS, DEFAULT_MEDICINE_DAILY_LIMIT, DEFAULT_SENSITIVE_TOOLS, DEVICE_INPUT_TOOLS, MedicineLedger, NEVER_AUTO_APPROVE_TOOLS, STONE_ALLOWANCE, dayKey, detectSensitiveArgs, detectSpend, isSensitiveTool, stageOf, } from "./limits.js";
import { buildTransfer } from "./transfer.js";
import { ApprovalAudit, BypassTrace, StartupTrace, argsDigest, configFingerprint } from "./audit.js";
import { JsonlNotifier, makeEvent } from "./notify.js";
/** 執行前複查失敗（ark-auto 等模組會 catch 這個錯誤並回報原因）。 */
export class GuardDenied extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'GuardDenied';
        this.code = code;
    }
}
/**
 * guard 內部的「免武裝」白名單（寫死在程式碼，不信任模組自報）。
 * 語意：這些工具只讀狀態、或只改本機設定，完全不碰遊戲畫面，因此不需要武裝即可呼叫。
 * 新工具要變成「永遠 allow」，只能改這裡並經人工審核。
 * 註：ark_configure 會寫本機 SQLite prefs（不送任何輸入給遊戲），每次呼叫都由 ark-core 落 JSONL 稽核。
 */
export const GATE_READ_ONLY_WHITELIST = ['ark_status', 'ark_configure', 'ark_screenshot', 'maa_probe'];
export class ArkGuard extends Service {
    static inject = ['ark'];
    static Config = z.object({
        enabled: z.boolean().default(true).description('guard 總開關；false = 逃生門（全部 allow 並留稽核）。也可用環境變數 ARK_GUARD_DISABLED=1'),
        armed: z.boolean().default(false).description('是否武裝（允許執行類工具）。預設 false；P1 驗收前請保持 false'),
        approver: z.string().default('').description('批准人（寫進批准記錄）。未填就算 armed=true 也不生效'),
        medicinePerTaskLimit: z.natural().default(0).description('單次任務最多可用的理智藥（支）。0 = 不准用'),
        medicineDailyLimit: z.number().default(DEFAULT_MEDICINE_DAILY_LIMIT).description('理智藥每日上限（支）。0 = 不准用'),
        maxConsecutiveFailures: z.number().default(3).description('同一關連續失敗幾次熔斷'),
        maxConsecutiveAbnormalScreens: z.number().default(3).description('連續幾張異常畫面熔斷'),
        maxAttemptsPerStage: z.number().default(5).description('同一關最多自動嘗試幾次'),
        stallTimeoutMs: z.number().default(10 * 60 * 1000).description('多久沒進展算卡住（毫秒）'),
        watchdogIntervalMs: z.number().default(5000).description('卡住看門狗檢查間隔（毫秒），0 = 關閉'),
        sensitiveTools: z.array(z.string()).default([]).description('額外的敏感工具名（公招加急/高星標籤已內建）'),
        allowCreditPurchase: z.boolean().default(false).description('信用商店是否允許購買；false = 只領取'),
        allowRecruitExpedite: z.boolean().default(false).description('公招是否允許加急；false = 不加急'),
        autoApproveTools: z.array(z.string()).default([]).description('允許自動批准的 approval 類工具（預設空＝一律人工批准）。只在 armed 且 approver 合法時生效，每次都會寫稽核與通知'),
        approvalPolicy: z.string().default('ask').description('敏感操作未被白名單放行時：ask＝回 approval 請求等人工（預設）；deny＝直接拒絕（批准通道不可靠、不想無限等時用）'),
    });
    config;
    breaker;
    ledger;
    audit;
    startupAudit;
    bypassAudit;
    guardDir;
    /** 這份 guard 設定的 sha256 指紋；同時寫進啟動留痕與 ark_status。 */
    configFingerprint;
    notifier;
    pending = new Map();
    inflight = new Map();
    device = null;
    /** 帳本寫入失敗 → 之後不准再用理智藥（記不到帳就不准用）。 */
    ledgerBroken = false;
    /** 允許「未武裝但 dryRun」的模組（ark-auto 的 dryRun 用；只影響 action/approval）。 */
    dryRunModules = new Set();
    /** 紅線 9：目前進行中的戰鬥（背景或前景任務）；有任一筆即硬擋 device_tap / device_swipe。 */
    activeBattlesMap = new Map();
    /** 紅線 9：可選的純程式碼戰鬥畫面偵測器（不呼叫模型）。 */
    battleDetector = null;
    constructor(ctx, config) {
        super(ctx, 'arkGuard');
        this.config = config;
        this.guardDir = join(ctx.ark.config.dataDir, 'guard');
        this.breaker = new CircuitBreaker({
            maxConsecutiveFailures: config.maxConsecutiveFailures,
            maxConsecutiveAbnormalScreens: config.maxConsecutiveAbnormalScreens,
            maxAttemptsPerStage: config.maxAttemptsPerStage,
            stallTimeoutMs: config.stallTimeoutMs,
        });
        this.ledger = new MedicineLedger(join(this.guardDir, 'medicine-ledger.json'));
        this.audit = new ApprovalAudit(this.guardDir);
        this.startupAudit = new StartupTrace(this.guardDir);
        this.bypassAudit = new BypassTrace(this.guardDir);
        this.notifier = new JsonlNotifier(this.guardDir);
        this.configFingerprint = configFingerprint(this.configSnapshot());
        this.writeStartupTrace();
        const bypass = this.bypassActor();
        if (bypass)
            this.recordBypassTrigger(bypass);
        if (config.watchdogIntervalMs > 0) {
            ctx.effect(() => {
                const timer = setInterval(() => { void this.tick(); }, config.watchdogIntervalMs);
                timer.unref();
                return () => clearInterval(timer);
            });
        }
    }
    /** 武裝只認設定檔，而且 approver 必須是主人本人（白名單寫死）。 */
    get armed() {
        return this.config.armed === true && APPROVER_WHITELIST.includes(this.config.approver.trim());
    }
    get approverAuthorized() { return APPROVER_WHITELIST.includes(this.config.approver.trim()); }
    get capabilities() { return this.armed ? 'guarded' : 'query_only'; }
    /** ark-auto 的 dryRun：未武裝時允許該模組的 action/approval 工具（只產生 argv，不 spawn）。 */
    allowUnarmedDryRun(module) {
        this.dryRunModules.add(module);
        return () => { this.dryRunModules.delete(module); };
    }
    /**
     * 紅線 9：登記進行中的戰鬥（回傳冪等解除函式）。
     * 只要有任何進行中的戰鬥，device_tap / device_swipe 一律硬擋，不提供 allow_in_battle 繞過。
     */
    beginBattle(id, meta) {
        const entry = { id, tool: meta.tool, ...(meta.kind ? { kind: meta.kind } : {}), ...(meta.stage ? { stage: meta.stage } : {}), started_at: new Date().toISOString() };
        this.activeBattlesMap.set(id, entry);
        return () => {
            if (this.activeBattlesMap.get(id) === entry)
                this.activeBattlesMap.delete(id);
        };
    }
    /** 紅線 9：掛載純程式碼戰鬥畫面偵測器（傳 null 清除）。 */
    setBattleDetector(detector) { this.battleDetector = detector; }
    /** 紅線 9：同步狀態下是否處於戰鬥中（含背景戰鬥登記、同步戰鬥工具、breaker 操作中）。 */
    get inBattle() {
        if (this.activeBattlesMap.size > 0)
            return true;
        if (this.breaker.activeStage !== null)
            return true;
        for (const entry of this.inflight.values()) {
            if (BATTLE_TOOLS.includes(entry.tool))
                return true;
        }
        return false;
    }
    activeBattles() { return [...this.activeBattlesMap.values()]; }
    async detectBattleContext() {
        const registered = this.activeBattles()[0];
        if (registered) {
            const label = [registered.tool, registered.kind, registered.stage].filter(Boolean).join(' / ');
            return { inBattle: true, source: 'active_battle', detail: `執行中任務 ${label}（id=${registered.id}）` };
        }
        for (const entry of this.inflight.values()) {
            if (BATTLE_TOOLS.includes(entry.tool)) {
                return { inBattle: true, source: 'inflight_tool', detail: `同步戰鬥工具 ${entry.tool} 執行中` };
            }
        }
        if (this.breaker.activeStage !== null) {
            return { inBattle: true, source: 'breaker_operation', detail: `關卡操作進行中（${this.breaker.activeStage}）` };
        }
        if (this.battleDetector) {
            try {
                const hit = await this.battleDetector();
                if (hit?.inBattle) {
                    return { inBattle: true, source: 'screen_hud', detail: hit.reason || '偵測到戰鬥 HUD' };
                }
            }
            catch (e) {
                // fail-closed：戰鬥畫面偵測器異常時不得放行座標輸入
                return { inBattle: true, source: 'screen_hud_error', detail: `戰鬥畫面偵測失敗（fail-closed）：${String(e)}` };
            }
        }
        return null;
    }
    /** 執行前複查（縱深防禦）：碎石、理智藥上限、武裝、熔斷。違反時拋 GuardDenied。 */
    authorize(req) {
        if (req.stone > 0)
            throw new GuardDenied('stone', '紅線 1：碎石恆 0，沒有批准通道');
        if (this.breaker.isOpen)
            throw new GuardDenied('breaker', this.circuitMessage(this.breaker.trip));
        if (req.dry_run)
            return;
        if (!this.armed)
            throw new GuardDenied('not-armed', this.notArmedReason());
        if (req.medicine > 0) {
            if (this.ledgerBroken)
                throw new GuardDenied('medicine-ledger-broken', '理智藥帳本寫不進去，記不到帳就不准用');
            if (req.medicine > this.config.medicinePerTaskLimit) {
                throw new GuardDenied('medicine', `紅線 4：本次理智藥 ${req.medicine} 支超過單次任務上限 ${this.config.medicinePerTaskLimit} 支`);
            }
            const day = dayKey(new Date(), this.timezone());
            const used = this.ledger.used(day);
            if (used + req.medicine > this.config.medicineDailyLimit) {
                throw new GuardDenied('medicine', `紅線 4：今日已用 ${used} 支、這次要 ${req.medicine} 支，超過每日上限 ${this.config.medicineDailyLimit} 支`);
            }
        }
    }
    /** ark-auto 實際開跑前保留理智藥額度（記帳）。dryRun 不會呼叫。 */
    reserveMedicine(runId, tool, amount) {
        if (!(amount > 0))
            return { used_today: this.ledger.used(dayKey(new Date(), this.timezone())) };
        const day = dayKey(new Date(), this.timezone());
        try {
            const used = this.ledger.commit(day, amount);
            this.log('medicine_reserved', { run_id: runId, tool, day, amount });
            return { day_key: day, used_today: used, remaining: Math.max(0, this.config.medicineDailyLimit - used) };
        }
        catch (e) {
            this.ledgerBroken = true;
            this.log('medicine_reserve_failed', { run_id: runId, tool, error: String(e) });
            throw new GuardDenied('medicine-ledger-broken', `理智藥記帳失敗（${String(e)}）；記不到帳就不准用`);
        }
    }
    /** ark-auto 的黑畫面/逾時/結果不明：強制熔斷並回狀態。 */
    trip(runId, reason, evidence) {
        const code = reason === 'black-screen' ? 'abnormal_screen' : reason === 'timeout' || reason === 'stall' ? 'stall' : 'stage_failure';
        const record = this.breaker.forceTrip(code, String(evidence.stage ?? 'ark-auto'), `ark-auto：${reason}`);
        this.log('forced_trip', { run_id: runId, reason, code, evidence });
        void this.onTrip(record, 'ark-auto');
        return { ...record, tripped: true, reason, evidence };
    }
    /** 給 ark-auto 用的狀態快照（語意與 summary 相同）。 */
    status() { return this.summary(); }
    /** 人工復位熔斷（程式內部 API；**沒有**暴露成 ark 工具，維持「工具面不得有 guard/授權類工具」）。 */
    resetBreaker(runId, note) {
        const before = this.breaker.trip;
        this.breaker.reset();
        this.log('breaker_reset', { run_id: runId, note, previous: before?.code ?? null });
        return { reset: true, previous: before, note };
    }
    /** 給指紋與啟動留痕用的設定快照（行為相關欄位，排序後穩定）。 */
    configSnapshot() {
        return {
            enabled: this.config.enabled !== false,
            armed: this.config.armed === true,
            approver: this.config.approver.trim(),
            medicinePerTaskLimit: this.config.medicinePerTaskLimit,
            medicineDailyLimit: this.config.medicineDailyLimit,
            maxConsecutiveFailures: this.config.maxConsecutiveFailures,
            maxConsecutiveAbnormalScreens: this.config.maxConsecutiveAbnormalScreens,
            maxAttemptsPerStage: this.config.maxAttemptsPerStage,
            stallTimeoutMs: this.config.stallTimeoutMs,
            watchdogIntervalMs: this.config.watchdogIntervalMs,
            sensitiveTools: [...this.config.sensitiveTools].sort(),
            allowCreditPurchase: this.config.allowCreditPurchase === true,
            allowRecruitExpedite: this.config.allowRecruitExpedite === true,
        };
    }
    /**
     * 啟動留痕：每次 boot 都寫一行（含設定指紋），armed 真的成立時再發一筆高優先通知。
     * 這樣 cordis.yml 若被人偷改成 armed=true，事後可以從 startup.jsonl 的指紋變化和通知對出來。
     */
    writeStartupTrace() {
        const approver = this.config.approver.trim();
        const record = {
            ts: new Date().toISOString(),
            event: 'guard_startup',
            boot_id: this.ctx.ark.bootId,
            armed_requested: this.config.armed === true,
            armed_effective: this.armed,
            approver: approver || null,
            approver_authorized: this.approverAuthorized,
            approver_whitelist: [...APPROVER_WHITELIST],
            config_fingerprint: this.configFingerprint,
            approval_policy: this.config.approvalPolicy === 'deny' ? 'deny' : 'ask',
            auto_approve_tools: [...this.config.autoApproveTools],
            config: this.configSnapshot(),
        };
        try {
            this.startupAudit.append(record);
        }
        catch (e) {
            this.log('startup_audit_failed', { error: String(e) });
        }
        this.log('guard_startup', { armed_requested: record.armed_requested, armed_effective: record.armed_effective, fingerprint: this.configFingerprint });
        if (this.armed) {
            void this.notify(makeEvent({
                type: 'guard_armed',
                code: 'guard_armed',
                severity: 'critical',
                title: '護欄已武裝',
                message: `[ark-guard:armed] ark-guard 已武裝：approver=${approver}；設定指紋 ${this.configFingerprint}。武裝只認 cordis.yml，若沒人動過設定而 armed 變 true，請比對 dataDir/guard/startup.jsonl。`,
                requires_human: false,
                detail: { approver, config_fingerprint: this.configFingerprint, config: record.config },
            }));
        }
        else if (record.armed_requested) {
            void this.notify(makeEvent({
                type: 'guard_arm_rejected',
                code: 'guard_arm_rejected',
                severity: 'warn',
                title: '武裝被拒（approver 未授權）',
                message: `[ark-guard:arm-rejected] 設定裡 armed=true，但 approver「${approver || '（空白）'}」不在白名單（只接受 ${APPROVER_WHITELIST.join(' / ')}）→ 視為未武裝。若這不是你改的，請檢查 cordis.yml。`,
                requires_human: true,
                detail: { approver, approver_whitelist: [...APPROVER_WHITELIST], config_fingerprint: this.configFingerprint },
            }));
        }
    }
    notArmedReason() {
        if (this.config.armed !== true)
            return 'ark-guard 未武裝（guard.armed=false），執行類工具一律停用；目前只開放查詢（ark_status / ark_screenshot / maa_probe）。';
        const approver = this.config.approver.trim();
        if (!approver)
            return 'ark-guard 未武裝：approver 未填（要填主人的 humanId），執行類工具一律停用。';
        return `ark-guard 未武裝：approver「${approver}」不在白名單（只接受 ${APPROVER_WHITELIST.join(' / ')}），視為未授權；執行類工具一律停用。`;
    }
    setNotifier(notifier) { this.notifier = notifier; }
    /** P2 的裝置探測每跑一次就回報一次，熔斷訊息才有「缺視窗」的證據。 */
    observeDevice(evidence) { this.device = evidence; }
    snapshot() {
        const cfg = this.ctx.ark.config;
        return {
            settings: { runtime: cfg.runtime, server: cfg.server },
            device: this.device,
            maa: this.maaEvidence(),
        };
    }
    maaEvidence() {
        try {
            const probe = this.ctx.ark.store.getKv('maa.probe');
            if (!probe)
                return null;
            return { found: probe.found === true, core_ready: probe.core_ready === true };
        }
        catch {
            return null;
        }
    }
    timezone() { return this.ctx.ark.config.timezone; }
    keyOf(exec) { return String(exec.callId); }
    /** 對外 API：委派給 core 的宣告表（插件也可以在 apply 時直接呼叫 ctx.ark.declareTools）。 */
    declareTools(decls) { return this.ctx.ark.declareTools(decls); }
    /** 逃生門：設定 guard.enabled=false 或環境變數 ARK_GUARD_DISABLED=1（後者給「連設定都改不動」時用）。 */
    bypassActor() {
        const raw = (process.env.ARK_GUARD_DISABLED ?? '').trim().toLowerCase();
        const envOn = raw === '1' || raw === 'true' || raw === 'yes';
        const configOff = this.config.enabled === false;
        if (envOn && configOff)
            return 'env:ARK_GUARD_DISABLED=1 + config:guard.enabled=false';
        if (envOn)
            return 'env:ARK_GUARD_DISABLED=1';
        if (configOff)
            return 'config:guard.enabled=false';
        return null;
    }
    auditBypassCall(exec, actor, decision, reason) {
        try {
            this.bypassAudit.append({
                ts: new Date().toISOString(),
                boot_id: this.ctx.ark.bootId,
                event: 'guard_bypassed',
                actor,
                tool: exec.name,
                call_id: exec.callId ? String(exec.callId) : null,
                args_digest: argsDigest(exec.arguments),
                decision,
                reason,
            });
        }
        catch (e) {
            this.log('bypass_audit_failed', { error: String(e) });
        }
        this.log('guard_bypassed', { actor, tool: exec.name, decision });
    }
    /** 逃生門觸發（初始化時一次）：留稽核 + 發高優先通知。 */
    recordBypassTrigger(actor) {
        const reason = `逃生門：guard 被停用（${actor}），已降級為唯讀放行；ark 領域非唯讀工具仍 deny`;
        try {
            this.bypassAudit.append({ ts: new Date().toISOString(), boot_id: this.ctx.ark.bootId, event: 'guard_bypass_triggered', actor, mode: 'read_only', reason });
        }
        catch (e) {
            this.log('bypass_audit_failed', { error: String(e) });
        }
        this.log('guard_bypass_triggered', { actor });
        void this.notify(makeEvent({
            type: 'guard_bypass',
            code: 'guard_bypass',
            severity: 'critical',
            title: '逃生門：guard 降級為唯讀',
            message: `[ark-guard:bypass] guard 被停用（${actor}），已降級為唯讀：只放行 ${GATE_READ_ONLY_WHITELIST.join(' / ')} 與非 ark 工具；ark 領域其他工具照樣 deny。P2 有執行類工具後，停用等於放棄資源上限/熔斷/批准。`,
            requires_human: true,
            detail: { actor, mode: 'read_only', read_only_whitelist: [...GATE_READ_ONLY_WHITELIST] },
        }));
    }
    /** 逃生門降級：只放行唯讀白名單與域外工具；其餘 ark 領域工具照樣 deny。 */
    evaluateReadOnly(exec, actor) {
        const name = exec.name;
        const arkName = ARK_TOOL_PREFIX.test(name);
        const declared = this.ctx.ark.toolDeclarations.has(name);
        if (GATE_READ_ONLY_WHITELIST.includes(name) || (!arkName && !declared)) {
            const reason = '逃生門降級：唯讀工具或域外工具';
            this.auditBypassCall(exec, actor, 'allow', reason);
            return { kind: 'allow' };
        }
        const reason = `[ark-guard:bypass-readonly] 逃生門降級：guard 已停用（${actor}），只放行唯讀工具（${GATE_READ_ONLY_WHITELIST.join(' / ')}）與非 ark 工具；「${name}」不是唯讀（或漏宣告）→ 照樣 deny。`;
        this.auditBypassCall(exec, actor, 'deny', reason);
        return { kind: 'deny', reason };
    }
    // ---------------- pre-execute 門禁 ----------------
    async evaluate(exec) {
        // 6) 逃生門最先判：設定或環境變數任一成立 → 降級為「唯讀放行」（不是全部放行）。
        const bypassActor = this.bypassActor();
        if (bypassActor)
            return this.evaluateReadOnly(exec, bypassActor);
        const name = exec.name;
        const arkName = ARK_TOOL_PREFIX.test(name);
        const declaration = this.ctx.ark.toolDeclarations.get(name);
        const declared = declaration !== undefined;
        // 2) 真正的域外（未宣告且不是 ark 前綴）→ 不歸 guard 管。
        if (!arkName && !declared)
            return { kind: 'allow' };
        // 3) ark 命名空間內漏宣告 → fail-closed。
        if (arkName && !declared) {
            const reason = `[ark-guard:undeclared] 已擋下：工具「${name}」屬於 ark 命名空間（ark_/maa_/device_）但沒有在宣告表裡。漏宣告一律 deny；請在註冊該工具的插件 apply 時 declareTools({ name, source })。`;
            this.log('undeclared_ark_tool_denied', { tool: name });
            return { kind: 'deny', reason };
        }
        // 4) tier 判定：query / configure 免武裝直接放行（tier 由模組在 registerArkTool 宣告；
        //    沒有 tier 的舊宣告才退回硬編白名單當 legacy fallback）。
        const tier = declaration?.tier;
        const queryLike = tier === 'query' || tier === 'configure' || (tier === undefined && GATE_READ_ONLY_WHITELIST.includes(name));
        if (queryLike)
            return { kind: 'allow' };
        // 5) 已宣告但非唯讀 → 走原有門禁。
        const args = exec.arguments;
        const spend = detectSpend(args);
        const stage = stageOf(name, args);
        if (spend.stone > STONE_ALLOWANCE) {
            const message = `[ark-guard:stone] 已硬擋：這次操作要花碎石（${spend.stone_paths.join('、') || 'stone'} 合計 ${spend.stone} 顆）。ark 紅線是碎石恆 0，任何模式都不得自動碎石，也沒有批准通道。`;
            this.log('stone_forbidden', { tool: name, stone: spend.stone, paths: spend.stone_paths, stage });
            await this.notify(makeEvent({
                type: 'limit_blocked', code: 'stone_forbidden', severity: 'critical', title: '碎石硬擋',
                message, requires_human: false, stage, step: '資源上限檢查',
                detail: { tool: name, stone: spend.stone, paths: spend.stone_paths },
            }));
            return { kind: 'deny', reason: message };
        }
        if (!this.armed) {
            const source = declaration?.source;
            if (source && this.dryRunModules.has(source)) {
                this.log('dry_run_unarmed_allow', { tool: name, module: source, stage });
                return { kind: 'allow' };
            }
            const message = `[ark-guard:not-armed] 已擋下：${this.notArmedReason()}`;
            this.log('not_armed', { tool: name, stage, armed_requested: this.config.armed === true, approver_authorized: this.approverAuthorized });
            return { kind: 'deny', reason: message };
        }
        if (this.breaker.isOpen) {
            return { kind: 'deny', reason: this.circuitMessage(this.breaker.trip) };
        }
        const verdict = this.breaker.canAttempt(stage, `準備呼叫 ${name}`);
        if (!verdict.allowed && verdict.trip) {
            await this.onTrip(verdict.trip, name);
            return { kind: 'deny', reason: this.circuitMessage(verdict.trip) };
        }
        const day = dayKey(new Date(), this.timezone());
        if (spend.medicine > 0 && this.ledgerBroken) {
            const message = '[ark-guard:medicine-ledger] 已硬擋：理智藥帳本寫不進去（dataDir 不可寫），記不到帳就不准再用藥。請先修好資料目錄或手動確認本日用量。';
            this.log('medicine_ledger_broken', { tool: name, stage });
            return { kind: 'deny', reason: message };
        }
        if (spend.medicine > 0) {
            const used = this.ledger.used(day);
            const limit = this.config.medicineDailyLimit;
            if (used + spend.medicine > limit) {
                const message = `[ark-guard:medicine-limit] 已硬擋：今日（${day} ${this.timezone()}）理智藥已用 ${used} 支，這次要再用 ${spend.medicine} 支，超過每日上限 ${limit} 支。等明天，或請人調整 guard.medicineDailyLimit；程式不會放行。`;
                this.log('medicine_limit', { tool: name, day, used, request: spend.medicine, limit });
                await this.notify(makeEvent({
                    type: 'limit_blocked', code: 'medicine_limit', severity: 'critical', title: '理智藥超上限',
                    message, requires_human: true, stage, step: '資源上限檢查',
                    detail: { tool: name, day, used, request: spend.medicine, limit },
                }));
                return { kind: 'deny', reason: message };
            }
        }
        const sensitiveArg = detectSensitiveArgs(args);
        // 紅線 9：device_tap / device_swipe 只處理突發彈窗，戰鬥中一律硬擋（不提供 allow_in_battle 繞過）。
        if (DEVICE_INPUT_TOOLS.includes(name)) {
            const battle = await this.detectBattleContext();
            if (battle?.inBattle) {
                const message = `[ark-guard:redline-9] 已硬擋：偵測到戰鬥進行中（${battle.detail}），紅線 9 禁止在戰鬥中使用 ${name}（只處理突發彈窗，不提供 allow_in_battle 繞過）。`;
                this.log('redline9_battle_input_denied', { tool: name, source: battle.source, detail: battle.detail, stage });
                await this.notify(makeEvent({
                    type: 'limit_blocked', code: 'redline9_battle_input', severity: 'warn', title: '紅線 9：戰鬥中禁止座標輸入',
                    message, requires_human: false, stage, step: '紅線 9 檢查',
                    detail: { tool: name, source: battle.source, detail: battle.detail },
                }));
                return { kind: 'deny', reason: message };
            }
        }
        // 敏感操作 = 內建清單 / 參數訊號 / tier=approval（需 tools/pre-execute 回 ask）。
        const sensitive = isSensitiveTool(name, this.config.sensitiveTools)
            ? `工具 ${name} 屬敏感操作`
            : (sensitiveArg
                ? `參數屬敏感操作：${sensitiveArg}`
                : (tier === 'approval' ? `工具 ${name} 的 tier 是 approval（需人工批准）` : null));
        const entry = {
            tool: name,
            action: name,
            stage,
            digest: argsDigest(args),
            approval: sensitive ? 'ask' : 'none',
            medicine: spend.medicine,
        };
        const neverAutoApprove = NEVER_AUTO_APPROVE_TOOLS.includes(name);
        if (sensitive && neverAutoApprove && this.config.autoApproveTools.includes(name)) {
            this.log('auto_approve_ignored', { tool: name, reason: 'redline-9: never auto-approve device input' });
        }
        // 人在設定裡明確把這個工具列進 autoApproveTools（且必須 armed + approver 合法、且不在 NEVER_AUTO_APPROVE_TOOLS）時，
        // 不再發 approval 請求；但仍然留一筆稽核與通知，事後可查是誰在什麼時候放行的。
        if (sensitive && !neverAutoApprove && this.config.autoApproveTools.includes(name)) {
            this.audit.append({
                ts: new Date().toISOString(),
                event: 'granted',
                action: entry.action, tool: name, call_id: this.keyOf(exec),
                approved_by: this.config.approver,
                approval_source: this.config.approvalPolicy === 'deny'
                    ? 'ark-guard autoApproveTools（policy=deny 覆寫，未發 approval 請求）'
                    : 'ark-guard autoApproveTools（設定白名單，未發 approval 請求）',
                args_digest: entry.digest,
                stage,
                reason: sensitive,
            });
            this.log('approval_auto', { tool: name, stage, action: sensitive, approver: this.config.approver });
            await this.notify(makeEvent({
                type: 'approval_resolved', code: 'approval_auto', severity: 'warn', title: '敏感操作自動放行',
                message: `依設定自動放行：${name}（${sensitive}）。approver=${this.config.approver}；要收回請把 guard.autoApproveTools 裡的 ${name} 拿掉。`,
                requires_human: false, stage, step: '權限門禁', detail: { tool: name, digest: entry.digest, sensitive },
            }));
            this.pending.set(this.keyOf(exec), entry);
            return { kind: 'allow' };
        }
        if (sensitive) {
            const policy = this.config.approvalPolicy === 'deny' ? 'deny' : 'ask';
            if (policy === 'deny') {
                // 批准通道不可靠（DSH 的待批卡在資料層沒有落腳點、也沒有 TTL）時，
                // 由人在設定裡選 deny：立刻 fail-closed，不要讓 turn 無限等一張可能永遠不來的卡。
                this.audit.append({
                    ts: new Date().toISOString(),
                    event: 'denied',
                    action: entry.action, tool: name, call_id: this.keyOf(exec),
                    approved_by: 'none',
                    approval_source: 'ark-guard approvalPolicy=deny（reason=approval-channel-unavailable；未發請求，直接拒絕）',
                    args_digest: entry.digest,
                    stage,
                    reason: sensitive,
                });
                this.log('approval_policy_denied', { tool: name, stage, action: sensitive, reason: 'approval-channel-unavailable', never_auto_approve: neverAutoApprove });
                const remedy = neverAutoApprove
                    ? `紅線 9：${name} 不可加入 autoApproveTools 自動放行，必須經人工批准（將 guard.approvalPolicy 改回 ask）`
                    : `自救：把 ${name} 加進 guard.autoApproveTools 白名單、改用不需批准的等價工具，或把 guard.approvalPolicy 改回 ask`;
                await this.notify(makeEvent({
                    type: 'approval_resolved', code: 'approval_denied', severity: 'warn', title: '敏感操作直接拒絕',
                    message: `依設定直接拒絕：${name}（${sensitive}）。approvalPolicy=deny（approval-channel-unavailable）。${remedy}。`,
                    requires_human: false, stage, step: '權限門禁', detail: { tool: name, digest: entry.digest, never_auto_approve: neverAutoApprove },
                }));
                return { kind: 'deny', reason: `[ark-guard:approval-policy] 敏感操作被拒：${name}（${sensitive}）；reason=approval-channel-unavailable。${remedy}。` };
            }
            this.pending.set(this.keyOf(exec), entry);
            this.audit.append({
                ts: new Date().toISOString(),
                event: 'requested',
                action: entry.action, tool: name, call_id: this.keyOf(exec),
                approved_by: 'pending',
                approval_source: 'dsh tools/pre-execute ask',
                args_digest: entry.digest,
                stage,
                reason: sensitive,
            });
            this.log('approval_requested', { tool: name, stage, action: sensitive });
            await this.notify(makeEvent({
                type: 'approval_requested', code: 'approval_required', severity: 'warn', title: '敏感操作待批准',
                message: `需要人批准：${name}（${sensitive}）。批准由 dsh 的 approval 服務決定；沒有 approval 服務時一律拒絕（fail-closed）。`,
                requires_human: true, stage, step: '權限門禁', detail: { tool: name, digest: entry.digest, sensitive },
            }));
            return { kind: 'ask', reason: `[ark-guard:approval] 需要人批准：${name}（${sensitive}）；批准由 dsh approval 服務決定，沒有 approval 服務時一律拒絕。` };
        }
        this.pending.set(this.keyOf(exec), entry);
        return { kind: 'allow' };
    }
    /** tools/execute：呼叫真的派發了（代表批准通過、也代表這次嘗試開始）。 */
    async noteDispatched(exec) {
        const key = this.keyOf(exec);
        const entry = this.pending.get(key);
        if (!entry)
            return;
        this.pending.delete(key);
        this.inflight.set(key, entry);
        this.breaker.startAttempt(entry.stage);
        const now = new Date();
        if (entry.approval === 'ask') {
            this.audit.append({
                ts: now.toISOString(),
                event: 'granted',
                action: entry.action, tool: entry.tool, call_id: key,
                approved_by: this.config.approver.trim(),
                approval_source: 'dsh approval 服務（tools/pre-execute ask → allowed-once → 派發）',
                args_digest: entry.digest,
                stage: entry.stage,
            });
            this.log('approval_granted', { tool: entry.tool, stage: entry.stage });
        }
        if (entry.medicine > 0 && !entry.tool.startsWith('ark_auto_')) {
            const day = dayKey(now, this.timezone());
            try {
                this.ledger.commit(day, entry.medicine);
                this.log('medicine_committed', { tool: entry.tool, day, count: entry.medicine });
            }
            catch (e) {
                this.ledgerBroken = true;
                this.log('medicine_commit_failed', { tool: entry.tool, day, count: entry.medicine, error: String(e) });
            }
        }
    }
    /** tools/post-execute：被擋下的 ask 記 denied；真的跑完的記結果（可能熔斷）。 */
    async noteResult(exec, result) {
        const key = this.keyOf(exec);
        const pending = this.pending.get(key);
        if (pending) {
            this.pending.delete(key);
            if (pending.approval === 'ask') {
                const reason = result.isError ? result.error.message : '未取得批准結果';
                this.audit.append({
                    ts: new Date().toISOString(),
                    event: 'denied',
                    action: pending.action, tool: pending.tool, call_id: key,
                    approved_by: 'none',
                    approval_source: 'dsh tools/pre-execute ask（未通過批准）',
                    args_digest: pending.digest,
                    stage: pending.stage,
                    reason,
                });
                this.log('approval_denied', { tool: pending.tool, stage: pending.stage, reason });
            }
            return;
        }
        const entry = this.inflight.get(key);
        if (!entry)
            return;
        this.inflight.delete(key);
        const ok = !result.isError;
        const trip = this.breaker.recordResult(entry.stage, ok, ok ? '執行成功' : '執行失敗');
        if (trip)
            await this.onTrip(trip, entry.tool);
    }
    // ---------------- 熔斷入口（P2 的戰鬥/截圖流程呼叫） ----------------
    async recordScreen(check, stage) {
        const trip = this.breaker.recordScreen(check.valid, check.reason, stage ?? undefined);
        if (trip)
            await this.onTrip(trip, 'screenshot');
        return trip;
    }
    beginOperation(stage) { this.breaker.beginOperation(stage); }
    progress() { this.breaker.progress(); }
    endOperation() { this.breaker.endOperation(); }
    async tick(now = Date.now()) {
        const trip = this.breaker.checkStall(now);
        if (!trip)
            return null;
        await this.onTrip(trip, 'watchdog');
        return trip;
    }
    /** 熔斷訊息（可直接轉述）：停在哪一步、缺什麼、要不要人介入。 */
    transfer(trip = this.breaker.trip) {
        return trip ? buildTransfer(trip, this.snapshot()) : null;
    }
    circuitMessage(trip) {
        const summary = this.transfer(trip);
        return `[ark-guard:circuit-open] 已熔斷，不再執行：${summary ? summary.message : '（無熔斷詳細資料）'}`;
    }
    async onTrip(trip, tool) {
        const summary = buildTransfer(trip, this.snapshot());
        this.log('breaker_tripped', { code: trip.code, stage: trip.stage, step: trip.step, tool, message: summary.message });
        await this.notify(makeEvent({
            type: 'breaker_tripped',
            code: `circuit_open:${trip.code}`,
            severity: 'critical',
            title: '熔斷停手',
            message: `[ark-guard:circuit-open] 已熔斷，不再自動重試：${summary.message}`,
            requires_human: true,
            stage: trip.stage,
            step: trip.step,
            missing: summary.missing_labels,
            detail: { tool, trip, human_action: summary.human_action },
        }));
    }
    async notify(event) {
        try {
            await this.notifier.deliver(event);
        }
        catch (e) {
            this.log('notify_failed', { event: event.type, error: String(e) });
        }
    }
    log(kind, data) {
        try {
            this.ctx.ark.store.log(this.ctx.ark.bootId, 'ark-guard', kind, data);
        }
        catch { /* 記不到 log 不影響門禁 */ }
    }
    /** ark_status 用：一眼看完 guard 現況，不含任何操作。 */
    summary() {
        const day = dayKey(new Date(), this.timezone());
        const limit = this.config.medicineDailyLimit;
        const bypass = this.bypassActor();
        return {
            loaded: true,
            enabled: this.config.enabled !== false,
            bypass: { active: bypass !== null, actor: bypass },
            armed: this.armed,
            armed_requested: this.config.armed === true,
            approver: this.config.approver.trim() || null,
            approver_authorized: this.approverAuthorized,
            approver_whitelist: [...APPROVER_WHITELIST],
            config_fingerprint: this.configFingerprint,
            capabilities: this.capabilities,
            breaker: {
                open: this.breaker.isOpen,
                trip: this.breaker.trip,
                counters: this.breaker.counters,
                active_stage: this.breaker.activeStage,
                thresholds: this.breaker.thresholds,
            },
            limits: {
                stone_allowance: STONE_ALLOWANCE,
                medicine: {
                    daily_limit: limit,
                    day_key: day,
                    timezone: this.timezone(),
                    used_today: this.ledger.used(day),
                    remaining: this.ledger.remaining(day, limit),
                    ledger_ok: !this.ledgerBroken,
                },
            },
            approvals: {
                pending: this.pending.size,
                audit_dir: this.guardDir,
                policy: this.config.approvalPolicy === 'deny' ? 'deny' : 'ask',
                auto_approve_tools: this.config.autoApproveTools.filter(t => !NEVER_AUTO_APPROVE_TOOLS.includes(t)),
                never_auto_approve_tools: [...NEVER_AUTO_APPROVE_TOOLS],
                ignored_auto_approve_tools: this.config.autoApproveTools.filter(t => NEVER_AUTO_APPROVE_TOOLS.includes(t)),
                ...(this.config.approvalPolicy === 'deny' ? { note: 'deny：敏感工具僅 autoApproveTools 白名單可放行（不含 device_tap/device_swipe），其餘直接拒絕' } : { note: 'ask：敏感工具會發批准請求（本機待批卡無持久化/TTL，可能無限等待）' }),
            },
            battle: {
                in_battle: this.inBattle,
                active_battles: this.activeBattles(),
                hud_detector_registered: this.battleDetector !== null,
            },
            // 宣告表現況：有哪些工具被宣告（含 tier）、legacy 白名單、自報 readOnly 被忽略次數。
            declarations: {
                count: this.ctx.ark.toolDeclarations.size,
                tools: [...this.ctx.ark.toolDeclarations.values()].map(d => ({ name: d.name, source: d.source, tier: d.tier ?? null })),
                read_only_whitelist: [...GATE_READ_ONLY_WHITELIST],
                read_only_claims_ignored: this.ctx.ark.readOnlyClaimsIgnored,
            },
            sensitive_tools: [...DEFAULT_SENSITIVE_TOOLS, ...this.config.sensitiveTools],
        };
    }
}
/** approval 層的 ask 包裝（上游相容；目前沒有暴露 ark_guard_reset 工具，所以只會 passthrough）。 */
export async function approvalGate(name, next) {
    const decision = await next();
    if (decision.kind !== 'allow')
        return decision;
    if (name === 'ark_guard_reset')
        return { kind: 'ask', reason: 'ark-guard：ark_guard_reset 需要人工批准' };
    return decision;
}
export const gatePlugin = {
    name: 'ark-guard-gate',
    inject: ['tools', 'ark', 'arkGuard'],
    apply(ctx) {
        ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
            const decision = await ctx.arkGuard.evaluate(exec);
            return decision.kind === 'allow' ? next() : decision;
        }));
        ctx.effect(() => ctx.on('tools/execute', async (exec, next) => {
            await ctx.arkGuard.noteDispatched(exec);
            return next();
        }));
        ctx.effect(() => ctx.on('tools/post-execute', async (exec, result, next) => {
            await ctx.arkGuard.noteResult(exec, result);
            return next();
        }));
    },
};
export const name = 'ark-guard';
export const inject = ['tools', 'ark'];
export const Config = ArkGuard.Config;
export function apply(ctx, config) {
    ctx.plugin(ArkGuard, config);
    ctx.plugin(gatePlugin);
    ctx.effect(() => ctx.ark.registerModule('ark-guard', {
        stage: 'P1',
        implemented: true,
        note: '資源硬上限/熔斷/權限門禁/通知；預設未武裝（capabilities=query_only，執行類工具一律 deny）',
    }));
}
// hmr-probe: 此行用於確認 dsh 是否熱重載外掛（確認後刪除）
