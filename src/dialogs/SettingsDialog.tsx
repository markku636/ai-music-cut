import { useEffect, useRef, useState } from "react";
import { useDialogs } from "../store/dialogs";
import { BookMarked, Bot, Cog, ScrollText, Sliders, SlidersHorizontal, Type } from "lucide-react";
import { api, errMessage, type AppSettings } from "../api";
import { Button, Field, FormGrid, Input, Modal, Segmented, Select } from "../ui/index";
import { pickDirectory, pickOpenFile, toast } from "../ui";
import { useT } from "../i18n";
import { ffmpegSourceLabel } from "../ffmpegSource";
import { useUi, type Density } from "../store/ui";
import { useSettings } from "../store/settings";
import { useUpdater } from "../store/updater";
import { parseHotwords } from "../analysis/hotwords";
import HotwordsDialog from "./HotwordsDialog";
import LocalAsrSetup from "./LocalAsrSetup";
import AiBackendSettings, { AssistantSkills } from "./AiBackendSettings";

/**
 * 設定對話框。
 *
 * 原本是一頁到底：六個區塊全部展開，約 20 個控制項擠在一個 560px 的 modal 裡，
 * 而且不管你選了什麼後端，所有欄位都在。分成四個分頁之後，一次只需要面對一件事：
 *
 * - **常用**：輸出去哪、多大聲、預設剪多兇、ffmpeg、介面密度。
 * - **逐字稿**：本機辨識裝好沒、用哪個模型、講什麼語言、有哪些專有名詞。
 * - **AI**：用哪個後端，以及**那個後端**需要的欄位。
 * - **進階**：審核模型、提示詞、助手技能 —— 九成的人不會動。
 *
 * `focus` 進場（ffmpeg 缺失的 banner、逐字稿 placeholder 的「去設定」）要直接落在
 * 對的分頁上，所以初始分頁由 `focus` 決定，呼叫端不必知道分頁的存在。
 */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="text-[11px] text-fg/45 uppercase tracking-wide">{title}</div>
      <div className="min-w-0 overflow-x-hidden rounded-md border border-fg/10 p-3 space-y-3">{children}</div>
    </div>
  );
}

export type SettingsFocus = "asr" | "ffmpeg" | null;

type Tab = "general" | "asr" | "ai" | "advanced";

/** 從 banner / 流程列進來時要落在哪一頁。 */
const TAB_FOR_FOCUS: Record<"asr" | "ffmpeg", Tab> = { asr: "asr", ffmpeg: "general" };

export default function SettingsDialog({
  focus = null,
  onClose,
}: {
  focus?: SettingsFocus;
  onClose: () => void;
}) {
  // 由 DialogHost 掛載：掛著就是開著
  const open = true;
  const onOpenPrompts = () => {
    useDialogs.getState().close("settings");
    useDialogs.getState().open("prompts");
  };
  const t = useT();
  // v0.110 拿掉金鑰欄之後這裡改指本機辨識那一段（第一次用的人被導過來的地方）
  const asrSectionRef = useRef<HTMLDivElement>(null);
  const ffmpegInputRef = useRef<HTMLInputElement>(null);
  const [hotwordsOpen, setHotwordsOpen] = useState(false);
  const [highlight, setHighlight] = useState<SettingsFocus>(null);
  const [tab, setTab] = useState<Tab>(focus ? TAB_FOR_FOCUS[focus] : "general");

  // 從 banner / 流程列 / 狀態列進來：等 modal 進場後捲到該欄位、聚焦並高亮 1.5 秒
  useEffect(() => {
    if (!open || !focus) return;
    const el = focus === "asr" ? asrSectionRef.current : ffmpegInputRef.current;
    const id = window.setTimeout(() => {
      el?.scrollIntoView({ block: "center" });
      el?.focus();
      setHighlight(focus);
    }, 200);
    const off = window.setTimeout(() => setHighlight(null), 1900);
    return () => {
      window.clearTimeout(id);
      window.clearTimeout(off);
    };
  }, [open, focus]);
  const s = useSettings((x) => x.s);
  const save = useSettings((x) => x.save);
  const ffmpeg = useSettings((x) => x.ffmpeg);
  const probeAll = useSettings((x) => x.probeAll);
  const density = useUi((x) => x.density);
  const setDensity = useUi((x) => x.setDensity);

  const [draft, setDraft] = useState<AppSettings>(s);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (open) setDraft(s);
  }, [open, s]);

  const patch = (p: Partial<AppSettings>) => setDraft((d) => ({ ...d, ...p }));
  const commit = async (p: Partial<AppSettings>) => {
    patch(p);
    await save(p);
  };

  const detectFfmpeg = async () => {
    setBusy("ffmpeg");
    try {
      await save({ ffmpeg_path: draft.ffmpeg_path?.trim() || null });
      const r = await api.ffmpegDetect(draft.ffmpeg_path?.trim() || null);
      await probeAll();
      if (r.found) toast.success(`ffmpeg ${r.version}（${r.source}）`);
      else toast.error(t("找不到 ffmpeg"));
    } catch (e) {
      toast.error(errMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const hotwords = parseHotwords(draft.hotwords);
  const hotwordCount = hotwords.length;
  const hotwordPreview = hotwords.slice(0, 4).join("、") + (hotwordCount > 4 ? "…" : "");

  // 0–100 的數字自己不會說話：旁邊擺一個講得出口的詞。
  const aggr = draft.default_aggressiveness;
  const aggrWord = aggr <= 33 ? t("保守") : aggr <= 66 ? t("標準") : t("積極");
  const withReviewer = (draft.judge_roles || "editor+reviewer").includes("reviewer");

  return (
    <>
      <Modal
        open={open}
        onClose={onClose}
        title={t("設定")}
        icon={Cog}
        size="lg"
        footer={
          <Button variant="primary" onClick={onClose}>
            {t("關閉")}
          </Button>
        }
      >
        <div className="space-y-4">
          <Segmented
            full
            ariaLabel={t("設定分頁")}
            value={tab}
            onChange={setTab}
            options={[
              { value: "general", label: t("常用"), icon: Sliders },
              { value: "asr", label: t("逐字稿"), icon: Type },
              { value: "ai", label: t("AI"), icon: Bot },
              { value: "advanced", label: t("進階"), icon: SlidersHorizontal },
            ]}
          />

          {tab === "general" && (
            <div className="space-y-4">
              <Section title={t("輸出")}>
                <Field label={t("輸出資料夾")} hint={t("留空＝與來源同資料夾")}>
                  <div className="flex gap-2">
                    <Input value={draft.output_dir ?? ""} readOnly className="flex-1" />
                    <Button
                      variant="ghost"
                      onClick={async () => {
                        const d = await pickDirectory();
                        if (d) void commit({ output_dir: d });
                      }}
                    >
                      {t("選擇資料夾")}
                    </Button>
                    {draft.output_dir && (
                      <Button variant="ghost" onClick={() => void commit({ output_dir: null })}>
                        {t("清除")}
                      </Button>
                    )}
                  </div>
                </Field>
                <Field label={t("目標響度（LUFS）")} hint={t("不確定就用 -16：多數 podcast 平台的常見設定。")}>
                  <Select value={String(draft.target_lufs)} onChange={(e) => void commit({ target_lufs: Number(e.target.value) })}>
                    <option value="-14">-14（Spotify / YouTube）</option>
                    <option value="-16">-16（Podcast 立體聲）</option>
                    <option value="-19">-19（Podcast 單聲道）</option>
                    <option value="-23">-23（EBU R128 廣播）</option>
                  </Select>
                </Field>
              </Section>

              <Section title={t("剪輯預設")}>
                <Field
                  label={t("預設剪多兇：{word}（{n}）", { word: aggrWord, n: aggr })}
                  hint={t("越高剪掉的越多。新開的專案從這個值開始，每一集都還可以自己調。")}
                >
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={aggr}
                    onChange={(e) => patch({ default_aggressiveness: Number(e.target.value) })}
                    onMouseUp={() => void commit({ default_aggressiveness: draft.default_aggressiveness })}
                    className="w-full accent-[rgb(var(--c-accent))]"
                  />
                </Field>
              </Section>

              <Section title={t("音訊工具")}>
                <Field
                  label="ffmpeg"
                  hint={
                    ffmpeg?.found
                      ? `${ffmpeg.version} · ${ffmpegSourceLabel(ffmpeg.source)} · ${ffmpeg.ffmpeg_path}`
                      : t("找不到 ffmpeg；請安裝或指定 ffmpeg.exe / 其所在資料夾")
                  }
                >
                  <div className="flex gap-2">
                    <Input
                      ref={ffmpegInputRef}
                      value={draft.ffmpeg_path ?? ""}
                      onChange={(e) => patch({ ffmpeg_path: e.target.value })}
                      placeholder={t("留空＝自動偵測（PATH）")}
                      className={`flex-1 transition-shadow ${highlight === "ffmpeg" ? "ring-2 ring-accent" : ""}`}
                      spellCheck={false}
                    />
                    <Button
                      variant="ghost"
                      onClick={async () => {
                        const p = await pickOpenFile([{ name: "ffmpeg", extensions: ["exe", "*"] }]);
                        if (p) patch({ ffmpeg_path: p });
                      }}
                    >
                      …
                    </Button>
                    <Button onClick={() => void detectFfmpeg()} loading={busy === "ffmpeg"}>
                      {t("偵測")}
                    </Button>
                  </div>
                </Field>
              </Section>

              <Section title={t("更新")}>
                <UpdateSettings />
              </Section>

              <Section title={t("外觀")}>
                <Field label={t("介面密度")} hint={t("大螢幕用「寬鬆」讀起來比較不吃力；筆電用「緊湊」可以多看到幾列")}>
                  <Select value={density} onChange={(e) => setDensity(e.target.value as Density)}>
                    <option value="compact">{t("緊湊")}</option>
                    <option value="normal">{t("標準")}</option>
                    <option value="comfortable">{t("寬鬆")}</option>
                  </Select>
                </Field>
              </Section>
            </div>
          )}

          {tab === "asr" && (
            <div className="space-y-4">
              <Section title={t("本機辨識")}>
                <div ref={asrSectionRef} tabIndex={-1} className={`outline-none rounded-md transition-shadow ${highlight === "asr" ? "ring-2 ring-accent" : ""}`}>
                  <LocalAsrSetup value={draft.asr_model} onChange={(name) => void commit({ asr_model: name })} />
                </div>
              </Section>

              <Section title={t("辨識內容")}>
                <Field label={t("辨識語言")}>
                  <Select value={draft.asr_language} onChange={(e) => void commit({ asr_language: e.target.value })}>
                    <option value="zh">中文（zh/en 混講）</option>
                    <option value="en">English</option>
                    <option value="ja">日本語</option>
                    <option value="auto">auto</option>
                  </Select>
                </Field>
                <Field label={t("領域詞")} hint={t("人名 / 產品名 / 術語 —— 讓辨識器聽得對。跟「贅字管理」相反：那個決定哪些字要剪掉。")}>
                  <div className="flex items-center gap-2">
                    <span className="flex-1 truncate text-[12px] text-fg/55" title={draft.hotwords}>
                      {hotwordCount ? t("{n} 個詞：{list}", { n: hotwordCount, list: hotwordPreview }) : t("還沒有領域詞")}
                    </span>
                    <Button variant="ghost" icon={BookMarked} onClick={() => setHotwordsOpen(true)}>
                      {t("維護")}
                    </Button>
                  </div>
                </Field>
              </Section>
            </div>
          )}

          {tab === "ai" && (
            <div className="space-y-4">
              <Section title={t("後端")}>
                <AiBackendSettings draft={draft} patch={patch} commit={commit} />
              </Section>

              <Section title={t("AI 判讀")}>
                <FormGrid>
                  <Field label={t("AI 判讀")}>
                    <label className="flex items-center gap-2 h-7 text-sm">
                      <input type="checkbox" checked={draft.judge_enabled} onChange={(e) => void commit({ judge_enabled: e.target.checked })} />
                      {t("讓 AI 幫忙判斷哪些要剪")}
                    </label>
                  </Field>
                </FormGrid>
                {draft.judge_enabled ? (
                  <Field
                    label={t("AI 判讀角色")}
                    hint={t("剪輯提議剪什麼，審核站在相反立場覆核（只覆核判剪的）。兩邊意見相反的會留給你裁決，不會自動剪。")}
                  >
                    <Select value={draft.judge_roles || "editor+reviewer"} onChange={(e) => void commit({ judge_roles: e.target.value })}>
                      <option value="editor+reviewer">{t("剪輯 + 審核（兩個 agent）")}</option>
                      <option value="editor">{t("只有剪輯（比較快、比較省）")}</option>
                    </Select>
                  </Field>
                ) : (
                  <div className="text-[11px] text-fg/45">{t("關掉之後完全不會呼叫 AI：工具列、一鍵智慧剪輯、批次都不會。")}</div>
                )}
              </Section>
            </div>
          )}

          {tab === "advanced" && (
            <div className="space-y-4">
              <Section title={t("AI 判讀")}>
                <Field label={t("審核模型")} hint={t("第二輪覆核用；審核的工作比較單純，haiku 就夠")}>
                  <Select
                    value={draft.claude_review_model || "haiku"}
                    disabled={!withReviewer}
                    onChange={(e) => void commit({ claude_review_model: e.target.value })}
                  >
                    <option value="haiku">haiku</option>
                    <option value="sonnet">sonnet</option>
                    <option value="opus">opus</option>
                  </Select>
                </Field>
                <Field label={t("提示詞")} hint={t("剪輯 / 審核 / 節目筆記 / 助手四個角色的系統提示詞，可以直接改。")}>
                  <div className="flex">
                    <Button variant="ghost" icon={ScrollText} onClick={onOpenPrompts}>
                      {t("維護提示詞")}
                    </Button>
                  </div>
                </Field>
              </Section>

              <Section title={t("助手技能")}>
                <AssistantSkills draft={draft} />
              </Section>
            </div>
          )}
        </div>
      </Modal>
      {hotwordsOpen && <HotwordsDialog onClose={() => setHotwordsOpen(false)} />}
    </>
  );
}

/** 常用分頁的「更新」：兩個開關 + 一顆立即檢查。狀態跟「關於」共用同一個 updater store。 */
function UpdateSettings() {
  const t = useT();
  const autoCheck = useUpdater((s) => s.autoCheck);
  const autoDownload = useUpdater((s) => s.autoDownload);
  const setAutoCheck = useUpdater((s) => s.setAutoCheck);
  const setAutoDownload = useUpdater((s) => s.setAutoDownload);
  const phase = useUpdater((s) => s.phase);
  const checkNow = useUpdater((s) => s.checkNow);
  const download = useUpdater((s) => s.download);
  const installAndRestart = useUpdater((s) => s.installAndRestart);

  const status =
    phase.kind === "latest"
      ? t("已是最新版本")
      : phase.kind === "available"
        ? t("有新版 v{version}", { version: phase.version })
        : phase.kind === "downloading"
          ? t("正在下載 v{version}…", { version: phase.version })
          : phase.kind === "ready" || phase.kind === "installing"
            ? t("新版 v{version} 已下載完成", { version: phase.version })
            : phase.kind === "manual"
              ? t("有新版 v{version}，點擊前往下載").replace("{version}", phase.info.version)
              : phase.kind === "failed"
                ? t("檢查失敗（可能是離線），稍後再試")
                : t("目前版本 v{version}", { version: __APP_VERSION__ });

  return (
    <div className="space-y-2.5">
      <label className="flex items-start gap-2 text-[13px] cursor-pointer">
        <input type="checkbox" className="mt-0.5" checked={autoCheck} onChange={(e) => setAutoCheck(e.target.checked)} />
        <span>
          {t("啟動時自動檢查更新")}
          <span className="block text-[11px] text-fg/45">{t("開著的時候每 6 小時再看一次。離線或內網環境可以關掉。")}</span>
        </span>
      </label>
      <label className={`flex items-start gap-2 text-[13px] ${autoCheck ? "cursor-pointer" : "opacity-50"}`}>
        <input type="checkbox" className="mt-0.5" disabled={!autoCheck} checked={autoDownload} onChange={(e) => setAutoDownload(e.target.checked)} />
        <span>
          {t("有新版就在背景下載")}
          <span className="block text-[11px] text-fg/45">{t("下載完會提示，按「重新啟動」才安裝 —— 不會在你剪到一半時自己關掉。")}</span>
        </span>
      </label>
      <div className="flex items-center gap-2 pt-0.5">
        <span className="text-[12px] text-fg/60 flex-1 tabular-nums">{status}</span>
        {phase.kind === "available" ? (
          <Button variant="primary" onClick={() => void download()}>
            {t("下載更新")}
          </Button>
        ) : phase.kind === "ready" || phase.kind === "installing" ? (
          <Button variant="primary" loading={phase.kind === "installing"} onClick={() => void installAndRestart()}>
            {t("立即重新啟動")}
          </Button>
        ) : (
          <Button loading={phase.kind === "checking"} disabled={phase.kind === "downloading"} onClick={() => void checkNow()}>
            {t("檢查更新")}
          </Button>
        )}
      </div>
    </div>
  );
}
