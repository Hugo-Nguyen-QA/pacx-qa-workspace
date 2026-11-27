import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Resolves the pacx-qa-workspace package root from either source (`repo/`, `repo/lib/`) or compiled `dist/` (`repo/dist/`, `repo/dist/lib/`). */
export function resolveRepoRoot(metaUrl: string = import.meta.url): string {
  let dir = path.dirname(fileURLToPath(metaUrl));
  for (let i = 0; i < 6; i++) {
    const pkgPath = path.join(dir, 'package.json');
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.name === 'pacx-qa-workspace') return dir;
      } catch {
        // ignore invalid package.json
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const fallback = path.dirname(fileURLToPath(metaUrl));
  return path.basename(fallback) === 'dist' ? path.dirname(fallback) : fallback;
}

export const REPO_ROOT = resolveRepoRoot(import.meta.url);

/** Loads `.env` from cwd or repo root without overwriting variables already set in `process.env`. */
export function loadRepoEnv(rootDir: string = REPO_ROOT): string | null {
  const candidates = [path.resolve(process.cwd(), '.env'), path.join(rootDir, '.env')];
  for (const envPath of candidates) {
    if (!fs.existsSync(envPath)) continue;
    try {
      process.loadEnvFile?.(envPath);
      return envPath;
    } catch {
      // ignore malformed env lines at startup
    }
  }
  return null;
}

loadRepoEnv(REPO_ROOT);
