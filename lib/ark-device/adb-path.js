/**
 * adb 不在 PATH 時的候選位置（只列出實際存在的檔案，不猜）。
 * 實機依據：MuMu 12（2026-12 版）在 C:\Program Files\Netease\MuMuPlayer\nx_main\adb.exe；
 * 舊版 MuMu 12 為 ...\Netease\MuMuPlayer-12.0\shell\adb.exe。
 * 掃描 Netease 底下每個子資料夾的 nx_main / shell，涵蓋改名或安裝到其他磁碟的情況。
 */
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
export function extraAdbCandidates(platform = process.platform, env = process.env) {
    const out = [];
    const add = (p) => { if (!out.includes(p) && existsSync(p))
        out.push(p); };
    if (platform === 'win32') {
        const j = join;
        const roots = new Set();
        for (const r of [env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramW6432])
            if (r)
                roots.add(r);
        for (const drive of ['C:', 'D:', 'E:', 'F:']) {
            roots.add(j(`${drive}\\`, 'Program Files'));
            roots.add(j(`${drive}\\`, 'Program Files (x86)'));
        }
        for (const root of roots) {
            const netease = j(root, 'Netease');
            if (!existsSync(netease))
                continue;
            let dirs = [];
            try {
                dirs = readdirSync(netease);
            }
            catch {
                continue;
            }
            for (const d of dirs.filter(n => /mumu/i.test(n))) {
                add(j(netease, d, 'nx_main', 'adb.exe'));
                add(j(netease, d, 'shell', 'adb.exe'));
            }
        }
        const local = env.LOCALAPPDATA || j(homedir(), 'AppData', 'Local');
        add(j(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
    }
    else if (platform === 'darwin') {
        for (const p of ['/opt/homebrew/bin/adb', '/usr/local/bin/adb', join(homedir(), 'Library', 'Android', 'sdk', 'platform-tools', 'adb')])
            add(p);
    }
    else {
        for (const p of ['/usr/bin/adb', '/usr/local/bin/adb', join(homedir(), 'Android', 'Sdk', 'platform-tools', 'adb')])
            add(p);
    }
    return out;
}
