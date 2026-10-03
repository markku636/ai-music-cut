// 自動更新：查 → 背景下載 → 提示重新啟動 → 安裝。
//
// 走 tauri-plugin-updater：請求由 Rust 發出（不受 webview CSP 管），讀 GitHub Release 的
// latest.json（tauri-action 打包時產生），下載後用 tauri.conf.json 裡的公鑰驗簽才安裝。
// 舊版只會「打 GitHub API 看版號、叫你自己去下載」，而且那個 fetch 一直被 CSP 擋掉 ——
// 「關於」裡永遠顯示「檢查失敗」就是這個原因。
//
// 查不到 latest.json（例如某一版 Release 沒附 updater 檔）時退回 GitHub API 只比版號，
// 至少還能告訴使用者「有新版，請手動下載」。
import { create } from "zustand";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { t } from "../i18n";
import { errMessage } from "../api";
import { enrichAnalysis } from "../pipeline/persist";
import { uiConfirm, useUi } from "../ui";
import { checkForUpdate, isNewer, type UpdateInfo } from "../updateCheck";
import { useProject } from "./project";

const AUTO_CHECK_KEY = "aicut:updateCheck"; // "0" = 關閉；預設開（沿用舊版的鍵，使用者的選擇不會被重置）
const AUTO_DOWNLOAD_KEY = "aicut:updateAutoDownload"; // "0" = 只提示不下載；預設開
const RECHECK_MS = 6 * 60 * 60 * 1000; // 長時間開著的 App 每 6 小時再看一次
const FIRST_CHECK_DELAY_MS = 8000; // 啟動後先讓開檔 / 探測工具跑完，不跟它們搶頻寬

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) !== "0";
  } catch {
    return true;
  }
}

function writeFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* 忽略寫入失敗 */
  }
}

export type UpdatePhase =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; version: string; notes?: string }
  | { kind: "downloading"; version: string; done: number; total?: number }
  | { kind: "ready"; version: string }
  | { kind: "installing"; version: string }
  /** 有新版但 App 內裝不了（Release 沒附 updater 檔）：只能導去下載頁。 */
  | { kind: "manual"; info: UpdateInfo }
  | { kind: "failed"; message: string };

interface UpdaterStore {
  phase: UpdatePhase;
  autoCheck: boolean;
  autoDownload: boolean;
  setAutoCheck: (on: boolean) => void;
  setAutoDownload: (on: boolean) => void;
  /** silent：背景自動檢查 —— 不顯示「檢查中 / 已是最新」，失敗也不吵。 */
  checkNow: (opts?: { silent?: boolean }) => Promise<void>;
  download: (opts?: { silent?: boolean }) => Promise<void>;
  installAndRestart: () => Promise<void>;
}

// Update 握著 Rust 端的資源（含下載好的安裝檔 bytes），不放進 store 以免被序列化 / 比較。
let pending: Update | null = null;

function replacePending(u: Update | null) {
  if (pending && pending !== u) void pending.close().catch(() => {});
  pending = u;
}

/** 背景階段（下載中 / 已下載 / 安裝中）不該被一次新的檢查蓋掉。 */
function busy(p: UpdatePhase): boolean {
  return p.kind === "downloading" || p.kind === "ready" || p.kind === "installing";
}

function toast(kind: "info" | "success" | "error", text: string, action?: { label: string; onClick: () => void }, ttlMs?: number) {
  useUi.getState().pushToast(kind, text, { action, ttlMs });
}

export const useUpdater = create<UpdaterStore>((set, get) => ({
  phase: { kind: "idle" },
  autoCheck: readFlag(AUTO_CHECK_KEY),
  autoDownload: readFlag(AUTO_DOWNLOAD_KEY),

  setAutoCheck: (on) => {
    writeFlag(AUTO_CHECK_KEY, on);
    set({ autoCheck: on });
  },
  setAutoDownload: (on) => {
    writeFlag(AUTO_DOWNLOAD_KEY, on);
    set({ autoDownload: on });
  },

  checkNow: async (opts) => {
    const silent = !!opts?.silent;
    if (busy(get().phase)) return;
    if (!silent) set({ phase: { kind: "checking" } });
    try {
      const u = await check({ timeout: 20_000 });
      if (!u) {
        replacePending(null);
        if (!silent || get().phase.kind === "checking") set({ phase: { kind: "latest" } });
        return;
      }
      replacePending(u);
      set({ phase: { kind: "available", version: u.version, notes: u.body } });
      if (silent && get().autoDownload) {
        void get().download({ silent: true });
      } else if (silent) {
        toast("info", t("有新版 v{version}", { version: u.version }), { label: t("下載更新"), onClick: () => void get().download() }, 15_000);
      }
    } catch (e) {
      // 沒有 latest.json / 驗簽設定不全 / 離線 —— 退回 GitHub API 只比版號
      const info = await checkForUpdate({ force: !silent });
      if (info && isNewer(info.version, __APP_VERSION__)) {
        set({ phase: { kind: "manual", info } });
      } else if (info) {
        if (!silent) set({ phase: { kind: "latest" } });
      } else if (!silent) {
        set({ phase: { kind: "failed", message: errMessage(e) } });
      }
    }
  },

  download: async (opts) => {
    const u = pending;
    if (!u || busy(get().phase)) return;
    let done = 0;
    let total: number | undefined;
    set({ phase: { kind: "downloading", version: u.version, done, total } });
    try {
      await u.download((ev) => {
        if (ev.event === "Started") total = ev.data.contentLength;
        else if (ev.event === "Progress") done += ev.data.chunkLength;
        else return;
        set({ phase: { kind: "downloading", version: u.version, done, total } });
      });
      set({ phase: { kind: "ready", version: u.version } });
      toast(
        "success",
        t("新版 v{version} 已下載完成，重新啟動就會套用", { version: u.version }),
        { label: t("立即重新啟動"), onClick: () => void get().installAndRestart() },
        60_000
      );
    } catch (e) {
      set({ phase: { kind: "available", version: u.version, notes: u.body } });
      if (!opts?.silent) toast("error", t("下載更新失敗：{msg}", { msg: errMessage(e) }));
    }
  },

  installAndRestart: async () => {
    const u = pending;
    const ph = get().phase;
    if (!u || ph.kind !== "ready") return;
    // 安裝會關掉 App（Windows 由安裝程式接手）：有路徑的專案先存，沒路徑的要使用者點頭。
    const proj = useProject.getState();
    if (proj.dirty && proj.path) {
      try {
        await proj.saveTo(proj.path, enrichAnalysis);
      } catch (e) {
        toast("error", t("存檔失敗，先不更新：{msg}", { msg: errMessage(e) }));
        return;
      }
    } else if (proj.dirty && proj.media.length > 0) {
      const ok = await uiConfirm(t("目前的專案還沒存檔，重新啟動後這些變更會不見。仍要更新嗎？"), {
        title: t("安裝更新"),
        danger: true,
        confirmText: t("仍要更新"),
      });
      if (!ok) return;
    }
    set({ phase: { kind: "installing", version: ph.version } });
    try {
      await u.install(); // Windows：這一步就會結束 App，安裝完自動重開
      await relaunch(); // macOS / Linux：要自己重啟
    } catch (e) {
      set({ phase: { kind: "ready", version: ph.version } });
      toast("error", t("安裝更新失敗：{msg}", { msg: errMessage(e) }));
    }
  },
}));

let started = false;

/**
 * 啟動自動更新排程（App 掛載時呼叫一次）。dev 模式不跑 —— dev 版號跟 Release 對不上，
 * 而且裝下去會把開發中的 App 換成正式版。
 */
export function startAutoUpdate(): () => void {
  if (started || import.meta.env.DEV) return () => {};
  started = true;
  const tick = () => {
    if (useUpdater.getState().autoCheck) void useUpdater.getState().checkNow({ silent: true });
  };
  const first = window.setTimeout(tick, FIRST_CHECK_DELAY_MS);
  const every = window.setInterval(tick, RECHECK_MS);
  return () => {
    started = false;
    window.clearTimeout(first);
    window.clearInterval(every);
  };
}
