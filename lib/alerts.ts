/**
 * Local alerts (Hugo, 2026-11-15): a bot offline for more than `offlineMinutes`, or a new verified FAIL in the
 * smoke / regression / commit run, shows a Windows notification on this PC and a banner on the dashboard.
 * Nothing leaves the machine (Discord stays off). Each alert is sent once per `repeatHours` (state/alerts.json).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const DEFAULT_ALERTS = { enabled: true, offlineMinutes: 10, repeatHours: 6, windowsNotification: true };

const offlineSince = new Map(); // bot id -> first time seen offline (ms)

/**
 * Pure: alerts from the probes and the reports. `bots` = [{ id, name, online }], `reports` = state.reports.
 * Returns [{ key, level, title, text, at }].
 */
export function computeAlerts({ bots = [], reports = {}, now = Date.now(), offlineMinutes = DEFAULT_ALERTS.offlineMinutes, since = offlineSince }: { bots?: any[]; reports?: Record<string, any>; now?: number; offlineMinutes?: number; since?: Map<any, any> }) {
  const out: any[] = [];
  for (const b of bots) {
    if (b.online) { since.delete(b.id); continue; }
    if (!since.has(b.id)) since.set(b.id, now);
    const mins = Math.floor((now - since.get(b.id)) / 60000);
    if (mins >= offlineMinutes) out.push({ key: `offline:${b.id}`, level: 'bad', title: `${b.name} offline`, text: `${b.name} không phản hồi ${mins} phút. Kiểm tra cửa sổ start-all hoặc chạy lại start-all-bots.cmd.`, at: new Date(since.get(b.id)).toISOString() });
  }
  // a FAIL counts only when it is verified (an unverified new flow FAILing is a question, not an alarm)
  const failed = (r) => r && (r.overallVerified ? r.overallVerified === 'FAIL' : r.overall === 'FAIL');
  const runs = [
    ['matrix', 'Hồi quy 4 site', reports.authMatrix],
    ['smoke', 'Smoke', reports.authSmoke],
    ['impact', 'Test theo thay đổi', reports.authImpact],
  ];
  for (const [kind, label, r] of runs) {
    if (!failed(r)) continue;
    const c = r.counts || {};
    out.push({ key: `fail:${kind}:${r.generatedAt || ''}`, level: 'bad', title: `${label} FAIL`, text: `${label} FAIL lúc ${r.generatedAt || '?'}: ${c.fail ?? '?'} fail, ${c.pass ?? '?'} pass. Mở dashboard mục Smoke / Hồi quy.`, at: r.generatedAt || null });
  }
  const cs = reports.commitSmoke?.runs?.[0];
  if (failed(cs)) out.push({ key: `fail:commit:${cs.sha}`, level: 'bad', title: `Commit ${cs.sha} FAIL`, text: `Test của commit ${cs.sha} (${String(cs.subject || '').slice(0, 60)}) FAIL. Mở dashboard mục Trello.`, at: cs.at || null });
  return out;
}

function readSent(runDir) { try { return JSON.parse(fs.readFileSync(path.join(runDir, 'state', 'alerts.json'), 'utf8')); } catch { return {}; } }
function writeSent(runDir, o) { try { fs.mkdirSync(path.join(runDir, 'state'), { recursive: true }); fs.writeFileSync(path.join(runDir, 'state', 'alerts.json'), JSON.stringify(o, null, 2)); } catch { /* best effort */ } }

/** Windows balloon notification; title/text go through env vars, never into the command line. */
export function notifyWindows(title, text) {
  if (process.platform !== 'win32') return;
  const ps = 'Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $n = New-Object System.Windows.Forms.NotifyIcon; $n.Icon = [System.Drawing.SystemIcons]::Warning; $n.Visible = $true; $n.ShowBalloonTip(15000, $env:PACX_ALERT_TITLE, $env:PACX_ALERT_TEXT, [System.Windows.Forms.ToolTipIcon]::Warning); Start-Sleep -Seconds 16; $n.Dispose()';
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], {
      env: { ...process.env, PACX_ALERT_TITLE: String(title).slice(0, 60), PACX_ALERT_TEXT: String(text).slice(0, 240) }, windowsHide: true, detached: true, stdio: 'ignore',
    });
    child.unref();
  } catch { /* no notification is not an error */ }
}

/** Sends the alerts that are new or due again; returns the current list (for the dashboard banner). */
export function processAlerts(runDir: string, input: Record<string, any>, opts: Record<string, any> = {}) {
  const o: Record<string, any> = { ...DEFAULT_ALERTS, ...opts };
  if (o.enabled === false) return [];
  const list = computeAlerts({ ...input, offlineMinutes: o.offlineMinutes });
  const sent = readSent(runDir), now = input.now || Date.now();
  let changed = false;
  for (const a of list) {
    const last = sent[a.key] ? Date.parse(sent[a.key]) : 0;
    if (now - last < o.repeatHours * 3600e3) continue;
    sent[a.key] = new Date(now).toISOString(); changed = true;
    if (o.windowsNotification && !process.env.PACX_BOT_HOME) notifyWindows(a.title, a.text);
    if (typeof o.log === 'function') o.log(`${a.title}: ${a.text}`);
  }
  // forget keys older than a week
  for (const k of Object.keys(sent)) if (now - Date.parse(sent[k]) > 7 * 86400e3) { delete sent[k]; changed = true; }
  if (changed) writeSent(runDir, sent);
  return list;
}
