/**
 * 命令執行入口（跨平台）：如果目標是 Node 腳本（.mjs/.cjs/.js），改用目前的 node 執行它。
 *
 * 用途：測試替身（test/fixtures/fake-adb.mjs、fake-maa.mjs）在 Windows 上沒有 bash，
 * 但 adb / maa-cli 的呼叫端只會拿到「一個可執行檔 + argv」。用 Node 腳本當替身時，
 * 這裡負責把「腳本路徑」換成「node 直譯器 + 腳本路徑」，其餘 spawn/stdout/stderr/逾時行為不變。
 *
 * 真實的 adb / maa-cli 等二進位（不含 .js 結尾）完全不受影響。
 */
import { run } from "./exec.js";
const NODE_SCRIPT = /\.(?:mjs|cjs|js)$/i;
export function commandTarget(bin, args) {
    return NODE_SCRIPT.test(bin) ? { bin: process.execPath, args: [bin, ...args] } : { bin, args: [...args] };
}
export function runCommand(bin, args, opts = {}) {
    const target = commandTarget(bin, args);
    return run(target.bin, target.args, opts);
}
