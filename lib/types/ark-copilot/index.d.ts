/**
 * ark-copilot：作業校驗 / dry-run / 失敗歸因。P2 Phase B。
 *
 * 三件事都只做「看與算」：吃使用者貼上或本機的 Copilot JSON / log，做結構校驗、攤平計畫、歸因排序。
 * **不呼叫 maa-cli、不送任何輸入、不開遊戲、不重跑**；tier 全部是 query，未武裝也能用。
 */
import type { Context } from '@deepseek-ai/cordis';
export declare const name = "ark-copilot";
export declare const inject: string[];
export declare function apply(ctx: Context): void;
