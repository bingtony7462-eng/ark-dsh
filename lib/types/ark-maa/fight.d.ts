export interface FightRequest {
    /** 省略＝打目前/上次那關（maa-cli 的 STAGE 是位置參數，leave empty）。 */
    stage?: string;
    times: number;
    medicine: number;
    /** 選填：覆寫由 ark-core.server 推導的客戶端類型；必須與伺服器一致。 */
    clientType?: MaaClientType;
    /** 選填：連戰次數（maa-cli --series；-1 停用切換、0 自動最大、1~6 指定）。未給時不帶參數，維持 0.1.x 行為。 */
    series?: number;
    /** 選填：達到指定掉落數量即停（maa-cli -D <item_id>=<count>）。 */
    drops?: Record<string, number>;
}
/** maa-cli 的 --client-type 可選值（maa-cli v0.7.8 `maa fight --help`）。 */
export declare const MAA_CLIENT_TYPES: readonly ["Official", "Bilibili", "Txwy", "YoStarEN", "YoStarJP", "YoStarKR"];
export type MaaClientType = typeof MAA_CLIENT_TYPES[number];
/** maa-cli ClientType::server_report()：Fight 掉落回報的 server 值；台服無對應（None）。 */
export declare function serverReport(clientType: MaaClientType): 'CN' | 'US' | 'JP' | 'KR' | null;
/** 純程式碼：檢查連戰與掉落參數。 */
export declare function checkFightExtras(series: unknown, drops: unknown): {
    series?: number;
    drops?: Record<string, number>;
};
/**
 * 依伺服器決定 --client-type。maa-cli 只有在 fight 任務帶 client_type 時才載入
 * resource/global/<client>（例如 txwy）；不帶就用國服資源，台服繁中 OCR 永遠比對不上。
 * 推不出來或與伺服器矛盾時直接報錯，不用國服資源硬跑。
 */
export declare function resolveClientType(server: string, override?: string): MaaClientType;
export declare function inspectProfile(dir: string | null, name: string): {
    name: string;
    path: string | null;
    error: string | null;
};
/** Only constructs arguments. Never starts MAA, authorizes medicine, or selects a device. */
export declare function fightArgv(input: FightRequest, address: string, profile: string, clientType: MaaClientType): string[];
