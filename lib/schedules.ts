/**
 * Unified Schedule Store for local & hosted dashboards.
 * Manages:
 *  - authScheduler (pacx-auth-bot :3888 — login, register, purchase 4-site sweep) -> state/auth-scheduler.json + Firestore qa_config/auth-scheduler
 *  - automation (unit, api, security, perf) -> state/automation-schedule.json + Firestore qa_config/automation-schedule
 *  - watch (taskOrchestration, autoResumeAi, autoRetestAi, allowInProgressTasks, interval/hours/days) -> state/schedules.json + Firestore qa_config/schedules
 *  - backup (nightly/interval git backup) -> state/schedules.json + Firestore qa_config/schedules
 *  - weeklyReport (auto Discord sync & Friday lock) -> state/schedules.json + Firestore qa_config/schedules
 */
import fs from 'fs';
import http from 'http';
import path from 'path';
import { loadAutomationSchedule, saveAutomationSchedule } from './automation-suites.js';
import { getFirestoreDoc, queueFirestoreSync } from './firebase-db.js';
import { readJsonSafe, writeJsonAtomic, clampInt, normalizeDays, normalizeTimes } from './shared.js';

export interface AuthSchedulerCfg {
  enabled: boolean;
  mode: 'core' | 'all' | 'smoke';
  times: string[];
  days: number[];
  utcOffsetHours: number;
  updatedAt?: string;
  updatedBy?: string;
}

export interface WatchScheduleCfg {
  taskOrchestration: boolean;
  autoResumeAi: boolean;
  autoRetestAi: boolean;
  allowInProgressTasks: boolean;
  intervalMinutes: number;
  days: number[];
  startHour: number;
  endHour: number;
  utcOffsetHours: number;
}

export interface BackupScheduleCfg {
  enabled: boolean;
  intervalHours: number;
  hour: number;
  utcOffsetHours: number;
}

export interface WeeklyReportScheduleCfg {
  enabled: boolean;
  updateIntervalMinutes: number;
  days: number[];
  startHour: number;
  endHour: number;
  fridayHour: number;
  utcOffsetHours: number;
}

export interface UnifiedSchedules {
  authScheduler: AuthSchedulerCfg;
  automation: ReturnType<typeof loadAutomationSchedule>;
  watch: WatchScheduleCfg;
  backup: BackupScheduleCfg;
  weeklyReport: WeeklyReportScheduleCfg;
  updatedAt?: string;
  updatedBy?: string;
}

const VALID_DAYS = normalizeDays;
const VALID_TIMES = normalizeTimes;

function schedulesFile(runDir: string) {
  return path.join(runDir, 'state', 'schedules.json');
}

function authScheduleFile(runDir: string) {
  return path.join(runDir, 'state', 'auth-scheduler.json');
}

export function normalizeAuthScheduler(raw: Record<string, any> = {}, fallback?: AuthSchedulerCfg): AuthSchedulerCfg {
  const base: AuthSchedulerCfg = fallback || {
    enabled: true,
    mode: 'core',
    times: ['10:00'],
    days: [1, 3, 5],
    utcOffsetHours: 7,
  };
  const modeRaw = String(raw.mode ?? base.mode).toLowerCase();
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : base.enabled,
    mode: (['core', 'all', 'smoke'].includes(modeRaw) ? modeRaw : base.mode) as 'core' | 'all' | 'smoke',
    times: VALID_TIMES(raw.times ?? base.times, base.times),
    days: VALID_DAYS(raw.days ?? base.days, base.days),
    utcOffsetHours: clampInt(raw.utcOffsetHours, -12, 14, base.utcOffsetHours),
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : base.updatedAt,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : base.updatedBy,
  };
}

export function loadUnifiedSchedules(runDir: string, cfg: Record<string, any> = {}): UnifiedSchedules {
  const localOv = readJsonSafe(schedulesFile(runDir), null) || {};
  const authOv = readJsonSafe(authScheduleFile(runDir), null) || {};
  const watchPol = readJsonSafe(path.join(runDir, 'state', '_watch-policy.json'), null) || {};

  const wBase = cfg?.watch || {};
  const wOv = localOv.watch || {};
  const watch: WatchScheduleCfg = {
    taskOrchestration: typeof wOv.taskOrchestration === 'boolean' ? wOv.taskOrchestration : (wBase.taskOrchestration === true),
    autoResumeAi: typeof watchPol.autoResumeAi === 'boolean'
      ? watchPol.autoResumeAi
      : (typeof wOv.autoResumeAi === 'boolean' ? wOv.autoResumeAi : (wBase.autoResumeAi === true)),
    autoRetestAi: typeof wOv.autoRetestAi === 'boolean' ? wOv.autoRetestAi : (wBase.autoRetestAi === true),
    allowInProgressTasks: typeof watchPol.allowInProgress === 'boolean'
      ? watchPol.allowInProgress
      : (typeof wOv.allowInProgressTasks === 'boolean' ? wOv.allowInProgressTasks : (wBase.allowInProgressTasks === true)),
    intervalMinutes: clampInt(wOv.intervalMinutes ?? wBase.intervalMinutes, 5, 1440, 30),
    days: VALID_DAYS(wOv.days ?? wBase.days, [1, 2, 3, 4, 5]),
    startHour: clampInt(wOv.startHour ?? wBase.startHour, 0, 23, 8),
    endHour: clampInt(wOv.endHour ?? wBase.endHour, 1, 24, 18),
    utcOffsetHours: clampInt(wOv.utcOffsetHours ?? wBase.utcOffsetHours, -12, 14, 7),
  };

  const bBase = cfg?.backup || {};
  const bOv = localOv.backup || {};
  const backup: BackupScheduleCfg = {
    enabled: typeof bOv.enabled === 'boolean' ? bOv.enabled : (bBase.enabled !== false),
    intervalHours: clampInt(bOv.intervalHours ?? bBase.intervalHours, 1, 168, 6),
    hour: clampInt(bOv.hour ?? bBase.hour, 0, 23, 22),
    utcOffsetHours: clampInt(bOv.utcOffsetHours ?? bBase.utcOffsetHours, -12, 14, 7),
  };

  const rBase = cfg?.weeklyReport || {};
  const rOv = localOv.weeklyReport || {};
  const weeklyReport: WeeklyReportScheduleCfg = {
    enabled: typeof rOv.enabled === 'boolean' ? rOv.enabled : (rBase.enabled !== false),
    updateIntervalMinutes: clampInt(rOv.updateIntervalMinutes ?? rBase.updateIntervalMinutes, 5, 1440, 30),
    days: VALID_DAYS(rOv.days ?? rBase.days, [1, 2, 3, 4, 5]),
    startHour: clampInt(rOv.startHour ?? rBase.startHour, 0, 23, 8),
    endHour: clampInt(rOv.endHour ?? rBase.endHour, 1, 24, 18),
    fridayHour: clampInt(rOv.fridayHour ?? rBase.fridayHour, 0, 23, 16),
    utcOffsetHours: clampInt(rOv.utcOffsetHours ?? rBase.utcOffsetHours, -12, 14, 7),
  };

  return {
    authScheduler: normalizeAuthScheduler(authOv),
    automation: loadAutomationSchedule(cfg, runDir),
    watch,
    backup,
    weeklyReport,
    updatedAt: typeof localOv.updatedAt === 'string' ? localOv.updatedAt : undefined,
    updatedBy: typeof localOv.updatedBy === 'string' ? localOv.updatedBy : undefined,
  };
}

function postJsonLocal(port: number, apiPath: string, payload: Record<string, any>, timeoutMs = 2500): Promise<{ ok: boolean; status?: number; data?: any; error?: string }> {
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: apiPath,
      method: 'POST',
      timeout: timeoutMs,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          resolve({ ok: (res.statusCode || 500) < 300, status: res.statusCode, data: JSON.parse(raw || '{}') });
        } catch {
          resolve({ ok: false, status: res.statusCode, error: 'bad json' });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.write(body);
    req.end();
  });
}

function getJsonLocal(port: number, apiPath: string, timeoutMs = 2000): Promise<{ ok: boolean; data?: any; error?: string }> {
  return new Promise((resolve) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: apiPath, timeout: timeoutMs }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try { resolve({ ok: (res.statusCode || 500) < 300, data: JSON.parse(raw || '{}') }); }
        catch { resolve({ ok: false, error: 'bad json' }); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'timeout' }); });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
}

export async function fetchLiveAuthScheduler(runDir: string) {
  const local = await getJsonLocal(3888, '/api/qa/schedule');
  if (local.ok && local.data?.config) {
    const cfg = normalizeAuthScheduler(local.data.config);
    writeJsonAtomic(authScheduleFile(runDir), cfg);
    return { online: true, config: cfg, status: local.data.status || null };
  }
  const cached = normalizeAuthScheduler(readJsonSafe(authScheduleFile(runDir), null) || {});
  return { online: false, config: cached, status: null };
}

export async function saveUnifiedSchedules(
  runDir: string,
  patch: Record<string, any> = {},
  cfg: Record<string, any> = {},
  opts: { updatedBy?: string; pushLocalAuth?: boolean } = {}
) {
  const nowIso = new Date().toISOString();
  const by = opts.updatedBy || 'dashboard';
  const cur = loadUnifiedSchedules(runDir, cfg);
  let authOnline = false;

  // 1. watch / backup / weeklyReport
  if (patch.watch || patch.backup || patch.weeklyReport) {
    const merged = loadUnifiedSchedules(runDir, {
      ...cfg,
      watch: { ...cur.watch, ...(patch.watch || {}) },
      backup: { ...cur.backup, ...(patch.backup || {}) },
      weeklyReport: { ...cur.weeklyReport, ...(patch.weeklyReport || {}) },
    });
    // Keep _watch-policy.json in sync with autoResumeAi & allowInProgressTasks so existing toggles stay coherent
    if (patch.watch && (typeof patch.watch.autoResumeAi === 'boolean' || typeof patch.watch.allowInProgressTasks === 'boolean')) {
      const polFile = path.join(runDir, 'state', '_watch-policy.json');
      const prevPol = readJsonSafe(polFile, {}) || {};
      writeJsonAtomic(polFile, {
        ...prevPol,
        ...(typeof patch.watch.autoResumeAi === 'boolean' ? { autoResumeAi: merged.watch.autoResumeAi } : {}),
        ...(typeof patch.watch.allowInProgressTasks === 'boolean' ? { allowInProgress: merged.watch.allowInProgressTasks } : {}),
        updatedAt: nowIso,
        by,
      });
    }
    const schedPayload = {
      watch: merged.watch,
      backup: merged.backup,
      weeklyReport: merged.weeklyReport,
      updatedAt: nowIso,
      updatedBy: by,
    };
    writeJsonAtomic(schedulesFile(runDir), schedPayload);
    queueFirestoreSync('qa_config', 'schedules', schedPayload, { runDir });
  }

  // 2. automation (0-token suites)
  if (patch.automation) {
    saveAutomationSchedule(runDir, patch.automation, cfg);
  }

  // 3. authScheduler (login / register / purchase)
  let authCfg = cur.authScheduler;
  if (patch.authScheduler) {
    authCfg = normalizeAuthScheduler({ ...cur.authScheduler, ...patch.authScheduler, updatedAt: nowIso, updatedBy: by }, cur.authScheduler);
    writeJsonAtomic(authScheduleFile(runDir), authCfg);
    queueFirestoreSync('qa_config', 'auth-scheduler', authCfg as unknown as Record<string, unknown>, { runDir });
    if (opts.pushLocalAuth !== false) {
      const live = await postJsonLocal(3888, '/api/qa/schedule', authCfg);
      authOnline = Boolean(live.ok);
    }
  }

  return {
    ok: true,
    authOnline,
    schedules: loadUnifiedSchedules(runDir, cfg),
    syncedToFirestore: true,
  };
}

/** Pulls newer schedule configs from Firestore (used so hosted dashboard updates propagate to local runners). */
export async function syncSchedulesFromFirestore(runDir: string, cfg: Record<string, any> = {}): Promise<boolean> {
  let changed = false;
  try {
    const remote = await getFirestoreDoc('qa_config', 'schedules', { runDir });
    if (remote) {
      const local = readJsonSafe(schedulesFile(runDir), null) || {};
      const rAt = typeof remote.updatedAt === 'string' ? Date.parse(remote.updatedAt) : 0;
      const lAt = typeof local.updatedAt === 'string' ? Date.parse(local.updatedAt) : 0;
      if (rAt && rAt > lAt) {
        writeJsonAtomic(schedulesFile(runDir), remote);
        changed = true;
      }
    }
  } catch { /* ignore */ }
  try {
    const remoteAuto = await getFirestoreDoc('qa_config', 'automation-schedule', { runDir });
    if (remoteAuto) {
      const localAuto = readJsonSafe(path.join(runDir, 'state', 'automation-schedule.json'), null) || {};
      const rAt = typeof remoteAuto.updatedAt === 'string' ? Date.parse(remoteAuto.updatedAt) : 0;
      const lAt = typeof localAuto.updatedAt === 'string' ? Date.parse(localAuto.updatedAt) : 0;
      if (rAt && rAt > lAt) {
        writeJsonAtomic(path.join(runDir, 'state', 'automation-schedule.json'), remoteAuto);
        changed = true;
      }
    }
  } catch { /* ignore */ }
  return changed;
}
