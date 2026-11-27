/**
 * Zero-token pre-analysis source & knowledge context extractor.
 * Replaces blind git/grep/read loops across `plan`, `analyze-worker`, and `analyze-merge`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const STOP_WORDS = new Set([
  'pacx', 'card', 'trello', 'internal', 'done', 'development', 'staging', 'feature',
  'portal', 'storefront', 'admin', 'customer', 'user', 'users', 'page', 'list',
  'check', 'verify', 'validate', 'should', 'system', 'when', 'with', 'from', 'into',
  'that', 'this', 'have', 'does', 'after', 'before', 'without', 'under', 'only',
  'when', 'test', 'cases', 'case', 'true', 'false', 'null', 'http', 'https',
]);

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', '.nuxt', 'out', 'test-results']);

/** Extracts high-signal search keywords and API/module paths from Trello card markdown. */
export function extractSearchTerms(cardText = '', maxTerms = 14) {
  const counts = new Map();
  const add = (tok, weight = 1) => {
    const t = String(tok || '').trim().toLowerCase();
    if (t.length < 3 || STOP_WORDS.has(t) || /^\d+$/.test(t)) return;
    counts.set(t, (counts.get(t) || 0) + weight);
  };

  for (const m of String(cardText).matchAll(/\/v\d+\/[a-z0-9_/:.-]+/gi)) {
    for (const seg of m[0].split('/')) add(seg, 4);
  }
  for (const m of String(cardText).matchAll(/\b[a-z][a-zA-Z0-9]{2,32}\b/g)) {
    const raw = m[0];
    const parts = raw.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[\s_-]+/);
    if (parts.length > 1) {
      for (const p of parts) add(p, 2);
    } else {
      add(raw, 1);
    }
  }
  for (const m of String(cardText).matchAll(/\b[a-z0-9]+-[a-z0-9-]{2,}\b/gi)) {
    for (const p of m[0].split('-')) add(p, 2);
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || b[0].length - a[0].length)
    .slice(0, maxTerms)
    .map(([k]) => k);
}

/** Scores a file path or line against extracted search terms. */
export function scoreTextMatch(text = '', terms: string[] = []) {
  const low = String(text).toLowerCase();
  let score = 0;
  for (const t of terms) {
    if (low.includes(t)) score += t.length >= 6 ? 2 : 1;
  }
  return score;
}

function listSourceFiles(srcDir: string, limit = 2500) {
  const files: string[] = [];
  if (!fs.existsSync(srcDir)) return files;
  const stack = [srcDir];
  while (stack.length && files.length < limit) {
    const cur = stack.pop()!;
    let ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of ents) {
      if (ent.isDirectory()) {
        if (!SKIP_DIRS.has(ent.name)) stack.push(path.join(cur, ent.name));
      } else if (ent.isFile() && /\.(ts|tsx|js|jsx|mjs|vue|sql|json|md)$/i.test(ent.name) && !/\.(test|spec)\./i.test(ent.name)) {
        files.push(path.relative(srcDir, path.join(cur, ent.name)).replace(/\\/g, '/'));
      }
    }
  }
  return files;
}

function findMatchingKnowledge(pacxRoot: string, terms: string[], maxRows = 12) {
  const out: { taskIndex: string[]; regressionMap: string[] } = { taskIndex: [], regressionMap: [] };
  const idxPath = path.join(pacxRoot, 'project', 'knowledge', 'task-index.md');
  if (fs.existsSync(idxPath)) {
    const scored = fs.readFileSync(idxPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.startsWith('|') && !/^\|\s*Task ID\b/i.test(l) && !/^\|\s*-+/.test(l))
      .map((l) => ({ line: l, score: scoreTextMatch(l, terms) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxRows);
    out.taskIndex = scored.map((x) => x.line);
  }

  const regPath = path.join(pacxRoot, 'project', 'knowledge', 'regression-map.md');
  if (fs.existsSync(regPath)) {
    const scored = fs.readFileSync(regPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.startsWith('|') && !/^\|\s*-+/.test(l))
      .map((l) => ({ line: l, score: scoreTextMatch(l, terms) }))
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, maxRows);
    out.regressionMap = scored.map((x) => x.line);
  }
  return out;
}

/** Fetches origin and fast-forwards the checked-out branch cleanly (never discards local edits). */
export function syncSourceGitCheckout(srcDir: string) {
  if (!fs.existsSync(path.join(srcDir, '.git'))) return { synced: false, reason: 'no .git' };
  const exec = (args: string[], timeout = 15000) => spawnSync('git', ['-C', srcDir, ...args], { encoding: 'utf8', windowsHide: true, timeout });
  const remotes = String(exec(['remote'], 5000).stdout || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!remotes.includes('origin')) return { synced: false, reason: 'no origin' };
  const fetchRes = exec(['fetch', '--prune', 'origin'], 20000);
  const branch = String(exec(['branch', '--show-current'], 5000).stdout || '').trim();
  let merged = false;
  if (branch && exec(['rev-parse', '--verify', `origin/${branch}`], 5000).status === 0) {
    merged = exec(['merge', '--ff-only', `origin/${branch}`], 10000).status === 0;
  }
  return { synced: fetchRes.status === 0, merged, branch };
}

/** Extracts route/controller/exported function/permission signatures from top source files at 0 AI tokens. */
export function extractCodeSignatures(srcDir: string, relPaths: string[] = [], maxChars = 2400) {
  const out: string[] = [];
  let used = 0;
  const sigRx = /^\s*(?:export\s+(?:default\s+)?(?:async\s+)?(?:function|class|const|interface|type)\s+\w+|(?:router|app)\.(?:get|post|put|patch|delete)\s*\(|@(?:Controller|Get|Post|Put|Patch|Delete)\s*\(|.*(?:checkPermission|requirePermission|hasPermission|customer\/[a-z/_-]+))/;
  for (const rel of relPaths.slice(0, 6)) {
    const full = path.join(srcDir, rel);
    if (!fs.existsSync(full)) continue;
    let lines: string[] = [];
    try {
      lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    } catch { continue; }
    const hits: string[] = [];
    for (let i = 0; i < lines.length && hits.length < 12; i++) {
      if (sigRx.test(lines[i])) hits.push(`  L${i + 1}: ${lines[i].trim().slice(0, 120)}`);
    }
    if (!hits.length) continue;
    const block = [`### ${rel}`, ...hits].join('\n');
    if (used + block.length > maxChars) break;
    out.push(block);
    used += block.length;
  }
  return out;
}

/** Collects git SHA/count/diffs and pre-filtered source paths + knowledge rows in 0 AI tokens. */
export function buildGitAndSourceContext({ pacxRoot, cardText = '', syncGit = true }: { pacxRoot?: string; cardText?: string; syncGit?: boolean } = {}) {
  const srcDir = path.join(pacxRoot!, 'project', 'source', 'pi-ecom-system');
  const terms = extractSearchTerms(cardText);
  const taskIdMatch = /(?:Card\s*#|#|\bPACX[-_])(\d{2,6})\b/i.exec(cardText);
  const taskId = taskIdMatch ? taskIdMatch[1] : '';
  let gitContextText = 'source folder missing: project/source/pi-ecom-system\n';
  const changedSourceFiles: string[] = [];

  if (fs.existsSync(srcDir)) {
    const syncInfo = syncGit ? syncSourceGitCheckout(srcDir) : null;
    const runGit = (args: string[]) => {
      const r = spawnSync('git', ['-C', srcDir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
      return r.status === 0 ? String(r.stdout || '').trim() : `(git ${args[0]} exit ${r.status})`;
    };
    const sha = runGit(['rev-parse', '--short', 'HEAD']);
    const fullSha = runGit(['rev-parse', 'HEAD']);
    const commitCount = runGit(['rev-list', '--count', 'HEAD']);
    const branch = runGit(['branch', '--show-current']);
    const log = runGit(['log', '--oneline', '-n', '20']);
    const recentStat = runGit(['log', '-n', '4', '--stat', '--format=--- %h %ad %s ---', '--date=short']);

    const kwParts = [
      ...(taskId ? [`PACX[-_ ]?${taskId}\\b`, `#${taskId}\\b`] : []),
      ...terms.slice(0, 5).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
    ];
    const keywordRegex = kwParts.join('\\|');
    const matchedCommits = keywordRegex
      ? runGit(['log', '--oneline', '-i', `--grep=${keywordRegex}`, '-n', '15'])
      : '';
    const remoteBranches = taskId ? runGit(['branch', '-r', '--list', `*${taskId}*`]) : '';
    const matchedShas: string[] = matchedCommits
      ? matchedCommits.split(/\r?\n/).map((l) => /^([0-9a-f]{7,})\b/.exec(l)?.[1]).filter((x): x is string => Boolean(x)).slice(0, 3)
      : [];
    const changedSet = new Set<string>();
    const diffBlocks: string[] = [];
    let diffBudget = 7500;
    for (const cSha of matchedShas) {
      const nameList = runGit(['show', '--name-only', '--pretty=format:', cSha]);
      if (nameList && !nameList.startsWith('(git ')) {
        for (const f of nameList.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
          if (/\.(ts|tsx|js|jsx|mjs|vue|sql|json)$/i.test(f) && !/\.(test|spec)\./i.test(f)) changedSet.add(f);
        }
      }
      if (diffBudget > 600) {
        const d = runGit(['show', '--stat', '--unified=2', cSha]).slice(0, Math.min(3500, diffBudget));
        if (d && !d.startsWith('(git ')) {
          diffBlocks.push(`## Compact diff (${cSha})\n${d}`);
          diffBudget -= d.length;
        }
      }
    }
    changedSourceFiles.push(...[...changedSet].slice(0, 15));

    gitContextText = [
      `branch: ${branch}`,
      `shortHead: ${sha}`,
      `head: ${fullSha}`,
      `commitCount: ${commitCount}`,
      ...(syncInfo?.synced ? [`syncedOrigin: true (ffMerged=${syncInfo.merged})`] : []),
      '',
      '## Recent 20 commits (git log --oneline -n 20)',
      log,
      '',
      '## Recent 4 commit file stats',
      recentStat,
      ...(remoteBranches && !remoteBranches.startsWith('(git ') ? ['', `## Remote branches matching #${taskId}`, remoteBranches] : []),
      ...(matchedCommits ? ['', '## Keyword-matched commits', matchedCommits] : []),
      ...(diffBlocks.length ? ['', ...diffBlocks] : []),
      '',
    ].join('\n');
  }

  const allFiles = listSourceFiles(srcDir);
  const changedLookup = new Set(changedSourceFiles);
  const matchedFilePaths = allFiles
    .filter((p) => !changedLookup.has(p))
    .map((p) => ({ p, score: scoreTextMatch(p, terms) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.p.localeCompare(b.p))
    .slice(0, 20)
    .map((x) => x.p);
  const sigFiles = [...changedSourceFiles, ...matchedFilePaths].slice(0, 6);
  const signatures = extractCodeSignatures(srcDir, sigFiles);

  const kn = findMatchingKnowledge(pacxRoot!, terms);
  const contextPackText = [
    '# Pre-fetched Context Pack (0-token helper)',
    `Search terms from card: ${terms.join(', ') || '(none)'}`,
    ...(changedSourceFiles.length ? [
      '',
      `## Directly Changed Source Files (${changedSourceFiles.length} — read these first)`,
      ...changedSourceFiles.map((p) => `- ${p}`),
    ] : []),
    '',
    `## Matching source files in project/source/pi-ecom-system (${matchedFilePaths.length} shown)`,
    ...(matchedFilePaths.length ? matchedFilePaths.map((p) => `- ${p}`) : ['- (no path keyword match; search targeted modules directly)']),
    ...(signatures.length ? [
      '',
      '## Key Routes & Exported Signatures (0-token pre-extracted)',
      ...signatures,
    ] : []),
    '',
    '## Matching task-index rows (potential REUSE/related tasks)',
    ...(kn.taskIndex.length ? kn.taskIndex : ['- (none)']),
    '',
    '## Matching regression-map rows',
    ...(kn.regressionMap.length ? kn.regressionMap : ['- (none)']),
    '',
  ].join('\n');

  return { terms, changedSourceFiles, gitContextText, contextPackText };
}
