#!/usr/bin/env node
// 一次性設定 App 內自動更新的簽章（在作者本機跑，不進 CI）。
//
//   node scripts/setup-updater.mjs            # 產生金鑰（若還沒有）+ 把公鑰寫進 tauri.conf.json
//   node scripts/setup-updater.mjs --secrets  # 再加上：用 gh 把私鑰 / 密碼存成 repo secrets
//
// 金鑰放在 ~/.tauri/ai-podcast-cut.key（+ .pub、.password），**永遠不進版控**。
// 弄丟私鑰或密碼 = 已安裝的 App 再也收不到更新（只能請使用者手動重裝），請另外備份。
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONF = join(ROOT, "src-tauri", "tauri.conf.json");
const REPO = "markku636/ai-music-cut";
const KEY = join(homedir(), ".tauri", "ai-podcast-cut.key");
const PUB = `${KEY}.pub`;
const PW = `${KEY}.password`;
const win = process.platform === "win32";

if (!existsSync(KEY)) {
  mkdirSync(dirname(KEY), { recursive: true });
  const pw = randomBytes(24).toString("base64url");
  writeFileSync(PW, pw);
  execFileSync(win ? "npx.cmd" : "npx", ["tauri", "signer", "generate", "--ci", "-w", KEY, "-p", pw], {
    cwd: ROOT,
    stdio: "inherit",
    shell: win,
  });
  console.log(`[setup-updater] 已產生金鑰：${KEY}`);
} else {
  console.log(`[setup-updater] 沿用既有金鑰：${KEY}`);
}

const pubkey = readFileSync(PUB, "utf8").trim();
const conf = JSON.parse(readFileSync(CONF, "utf8"));
if (conf.plugins?.updater?.pubkey === pubkey) {
  console.log("[setup-updater] tauri.conf.json 的公鑰已是最新");
} else {
  conf.plugins ??= {};
  conf.plugins.updater ??= {};
  conf.plugins.updater.pubkey = pubkey;
  writeFileSync(CONF, `${JSON.stringify(conf, null, 2)}\n`);
  console.log("[setup-updater] 已把公鑰寫進 src-tauri/tauri.conf.json（記得 commit）");
}

if (process.argv.includes("--secrets")) {
  const setSecret = (name, file) =>
    execFileSync("gh", ["secret", "set", name, "-R", REPO], { input: readFileSync(file), stdio: ["pipe", "inherit", "inherit"] });
  setSecret("TAURI_SIGNING_PRIVATE_KEY", KEY);
  if (existsSync(PW)) setSecret("TAURI_SIGNING_PRIVATE_KEY_PASSWORD", PW);
  console.log(`[setup-updater] 已設定 ${REPO} 的 TAURI_SIGNING_PRIVATE_KEY${existsSync(PW) ? " / _PASSWORD" : ""}`);
} else {
  console.log("[setup-updater] 還沒存 repo secrets：確認後加 --secrets 再跑一次");
}
console.log(`[setup-updater] 請備份 ${KEY} 與 ${PW}：弄丟就無法再發更新`);
