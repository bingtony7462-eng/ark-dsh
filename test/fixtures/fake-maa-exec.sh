#!/usr/bin/env bash
# 模擬會「執行」的 maa-cli（只用於 ark-auto 逾時 / 停止 / 子程序樹測試）。
# 探測指令與 fake-maa.sh 相同；fight / run / startup 依 FAKE_MAA_MODE：
#   hang     啟動一個子程序（sleep）並等待，用來驗證整棵程序樹被終止
#   complete 印出 maa-cli 格式的 Summary 後結束
D="$(cd "$(dirname "$0")" && pwd)"
[ -z "$FAKE_MAA_LOG" ] || printf '%s\n' "$*" >> "$FAKE_MAA_LOG"
case "$1" in
  --version|-V) echo "maa-cli v0.7.5" ;;
  version) printf 'maa-cli v0.7.5\nMaaCore v6.16.8\n' ;;
  --help|-h) cat "$D/maa-help-v0.7.5.txt" ;;
  dir) echo "${FAKE_MAA_CONFIG:-/tmp/fake-maa-config}" ;;
  fight|run|startup)
    case "$FAKE_MAA_MODE" in
      hang)
        sleep 30 &
        [ -z "$FAKE_MAA_CHILD" ] || echo $! > "$FAKE_MAA_CHILD"
        wait
        ;;
      complete)
        printf 'Summary\n----------------------------------------\n[Fight] 10:00:00 - 10:01:05 (1m 5s) Completed\nFight 1-7 1 times, drops:\n1. 固源岩 × 2\ntotal drops: 固源岩 × 2\n'
        ;;
      *) echo "fake-maa-exec: FAKE_MAA_MODE 未設定" >&2; exit 98 ;;
    esac
    ;;
  *) echo "fake-maa-exec: refusing '$*'" >&2; exit 97 ;;
esac
