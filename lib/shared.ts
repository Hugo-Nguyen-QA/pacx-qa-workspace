/**
 * Shared low-level utilities for pacx-qa-workspace:
 *  - Windows-safe atomic JSON I/O (`readJsonSafe`, `writeJsonAtomic`, `readTextSafe`)
 *  - Schedule normalization (`clampInt`, `normalizeDays`, `normalizeTimes`, `saigonParts`)
 */
import fs from 'node:fs';
import path from 'node:path';

export function readJsonSafe<T = any>(file: string, fallback?: any): T {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function readTextSafe(file: string, fallback = ''): string {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

export function writeJsonAtomic(file: string, data: unknown, mode = 0o644): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const body = JSON.stringify(data, null, 2) + '\n';
  fs.writeFileSync(tmp, body, { mode });
  try {
    fs.renameSync(tmp, file);
  } catch {
    // Windows: rename can fail (EPERM/EBUSY) while a reader holds the target. Write in place, never leave the .tmp behind.
    try {
      fs.writeFileSync(file, body, { mode });
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* already gone */ }
    }
  }
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
}

export function normalizeDays(raw: unknown, fallback: number[] = [1, 2, 3, 4, 5]): number[] {
  const arr = Array.isArray(raw) ? raw : [];
  const clean = [...new Set(arr.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b);
  return clean.length ? clean : fallback;
}

export function normalizeTimes(raw: unknown, fallback: string[] = ['10:00']): string[] {
  const list = Array.isArray(raw) ? raw : (typeof raw === 'string' ? raw.split(/[\s,;]+/) : fallback);
  const clean = [...new Set(
    list
      .map((s) => String(s || '').trim())
      .map((s) => /^(\d{1,2}):(\d{2})$/.exec(s))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => `${String(Math.min(23, Math.max(0, Number(m[1])))).padStart(2, '0')}:${String(Math.min(59, Math.max(0, Number(m[2])))).padStart(2, '0')}`)
  )].sort();
  return clean.length ? clean : fallback;
}

export function saigonParts(d: Date | number = new Date(), offsetHours = 7): { day: number; hour: number; minute: number; y: number; m: number; d: number } {
  const ms = typeof d === 'number' ? d : d.getTime();
  const s = new Date(ms + offsetHours * 3600e3);
  return {
    day: s.getUTCDay(),
    hour: s.getUTCHours(),
    minute: s.getUTCMinutes(),
    y: s.getUTCFullYear(),
    m: s.getUTCMonth() + 1,
    d: s.getUTCDate(),
  };
}
