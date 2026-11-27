/**
 * Zero-token Playwright Gate 1 & Trello card intake (replaces Chrome browsing in `plan` job).
 *
 * - Reads PACX-BMS board via Chrome PACX-QA CDP / Playwright.
 * - If card is missing or not in `Internal QA`, halts at Gate 1 immediately with 0 AI tokens spent.
 * - Otherwise writes outputs/reports/<ID>/card.md and orchestrator/git-context.txt so `plan` runs with --no-chrome.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseLinksMd, withChromeSession } from './browser.js';
import { extractCardTaskIds, readTrelloBoard, readTrelloCardFull } from './trello.js';
import { buildGitAndSourceContext } from './source-context.js';

/** Formats Trello card data (title, URL, list, description, checklists) as card.md. */
export function formatCardMd({ id, card, listName }: { id: string | number; card: any; listName?: string }) {
  const lines = [
    `# Card #${id}: ${card?.name || '(unknown)'}`,
    '',
    `- **URL**: ${card?.url || '-'}`,
    `- **List**: ${listName || card?.listName || '-'}`,
    `- **Trello ID**: ${card?.id || '-'} (short #${card?.idShort ?? '-'})`,
    '',
    '## Description',
    String(card?.desc || '').trim() || '(no description)',
    '',
    '## Checklists',
  ];
  const cls = Array.isArray(card?.checklists) ? card.checklists : [];
  if (!cls.length) {
    lines.push('(no checklists)');
  } else {
    for (const cl of cls) {
      lines.push(`### ${cl.name || 'Checklist'}`);
      for (const item of cl.checkItems || []) {
        const mark = item.state === 'complete' ? 'x' : ' ';
        lines.push(`- [${mark}] ${item.name || ''}`);
      }
      lines.push('');
    }
  }
  return lines.join('\n') + '\n';
}

/** Collects read-only HEAD SHA, commit count, diffs, and pre-matched source files. */
export function readGitContext(pacxRoot: string, cardText = '') {
  return buildGitAndSourceContext({ pacxRoot, cardText }).gitContextText;
}

/** Writes Gate 1 Intake artifacts (`card.md`, `git-context.txt`, `context-pack.md`, and `DONE` status). */
export function writePlanIntakeArtifacts({ id, pacxRoot, taskDir, reportDir, statusFile, card, listName }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; card: any; listName?: string }) {
  const cardFile = path.join(reportDir, 'card.md');
  const cardMd = formatCardMd({ id, card, listName: listName || card?.listName || '' });
  fs.writeFileSync(cardFile, cardMd);

  const ctx = buildGitAndSourceContext({ pacxRoot, cardText: cardMd });
  const gitContextFile = path.join(taskDir, 'git-context.txt');
  const contextPackFile = path.join(taskDir, 'context-pack.md');
  fs.writeFileSync(gitContextFile, ctx.gitContextText);
  fs.writeFileSync(contextPackFile, ctx.contextPackText);
  fs.writeFileSync(statusFile, 'DONE\n');
  return { status: 'DONE', gate1Passed: true, cardFile, gitContextFile, contextPackFile };
}

/** Fetches one Trello card (including description and checklists) via `trello-claude-bot` REST proxy. */
export async function fetchCardFromTrelloBot({
  id,
  boardId = '',
  trelloCardApiUrl = process.env.PACX_TRELLO_CARD_URL || 'http://127.0.0.1:3000/api/trello/card',
}: { id?: string | number; boardId?: string; trelloCardApiUrl?: string } = {}) {
  const cleanId = String(id || '').replace(/^#/, '').trim();
  if (!cleanId) return null;
  const base = String(trelloCardApiUrl).replace(/\/+$/, '');
  const qs = boardId ? `?boardId=${encodeURIComponent(boardId)}` : '';
  try {
    const res = await fetch(`${base}/${encodeURIComponent(cleanId)}${qs}`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(4500),
    });
    const j: any = await res.json().catch(() => null);
    if (res.status === 404 && j && j.found === false) {
      return { found: false, listName: '', card: null, source: 'trello-claude-bot-api' };
    }
    if (!res.ok || !j) return null;
    if (j.found === false) return { found: false, listName: '', card: null, source: 'trello-claude-bot-api' };
    if (j.found && j.card) {
      return {
        found: true,
        listName: j.listName || j.card.listName || '',
        card: j.card,
        source: 'trello-claude-bot-api',
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Returns true if Trello list name passes Gate 1 (Internal QA, or In Progress when allowInProgress is enabled). */
export function isIntakeListAllowed(listName?: string, allowInProgress = false) {
  const name = String(listName || '').trim();
  if (/^internal\s+qa$/i.test(name)) return true;
  if (allowInProgress && /^in\s+progress$/i.test(name)) return true;
  return false;
}

function finalizeTrelloLookup({ cleanId, found, listName, card, pacxRoot, taskDir, reportDir, statusFile, source = '', allowInProgress = false }: { cleanId: string; found: boolean; listName: string; card: any; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; source?: string; allowInProgress?: boolean }) {
  if (!found || !card) {
    const status = `BLOCKED: Gate 1 - card #${cleanId} not found on PACX-BMS board`;
    fs.writeFileSync(statusFile, status + '\n');
    return { gate1Passed: false, status, source };
  }

  const cardFile = path.join(reportDir, 'card.md');
  const cardMd = formatCardMd({ id: cleanId, card, listName });
  fs.writeFileSync(cardFile, cardMd);

  if (!isIntakeListAllowed(listName, allowInProgress)) {
    const expected = allowInProgress ? 'Internal QA or In Progress' : 'Internal QA';
    const status = `BLOCKED: Gate 1 - card #${cleanId} is in "${listName}", not ${expected} (Hugo drags it)`;
    fs.writeFileSync(statusFile, status + '\n');
    return { gate1Passed: false, status, cardFile, source };
  }

  const out = writePlanIntakeArtifacts({ id: cleanId, pacxRoot, taskDir, reportDir, statusFile, card, listName });
  return { ...out, source };
}

/**
 * Evaluates Gate 1 and scrapes card details without spending AI tokens.
 * When `cardData` or `cardJsonPath` is provided (or `trello-claude-bot` `:3000` serves the card), skips Chrome completely.
 * Returns { gate1Passed: boolean, status?: string, cardFile?: string, gitContextFile?: string, contextPackFile?: string }.
 */
export async function runPlaywrightPlanIntake({ id, pacxRoot, taskDir, reportDir, statusFile, cardData = null, cardJsonPath = null, allowInProgress = false, ...opts }: { id: string | number; pacxRoot: string; taskDir: string; reportDir: string; statusFile: string; cardData?: any; cardJsonPath?: string | null; allowInProgress?: boolean; [key: string]: any }) {
  const cleanId = String(id).replace(/^#/, '').trim();
  const links = parseLinksMd(pacxRoot);
  fs.mkdirSync(taskDir, { recursive: true });
  fs.mkdirSync(reportDir, { recursive: true });

  let preloadedCard = cardData;
  if (!preloadedCard && cardJsonPath && fs.existsSync(cardJsonPath)) {
    preloadedCard = JSON.parse(fs.readFileSync(cardJsonPath, 'utf8'));
  }
  if (preloadedCard) {
    return writePlanIntakeArtifacts({
      id: cleanId,
      pacxRoot,
      taskDir,
      reportDir,
      statusFile,
      card: preloadedCard,
      listName: preloadedCard.listName || 'Internal QA',
    });
  }

  const canUseApiFallback = !opts.forceChrome && opts.allowTrelloBotFallback !== false;
  let triedApi = false;
  const tryApiLookup = async () => {
    if (!canUseApiFallback || triedApi) return null;
    triedApi = true;
    return fetchCardFromTrelloBot({
      id: cleanId,
      boardId: links.trelloBoardId,
      trelloCardApiUrl: opts.trelloCardApiUrl,
    });
  };

  try {
    if (canUseApiFallback) {
      const apiHit = await tryApiLookup();
      if (apiHit) return finalizeTrelloLookup({ cleanId, ...apiHit, pacxRoot, taskDir, reportDir, statusFile, allowInProgress });
    }

    const res = await withChromeSession({ pacxRoot, ...opts }, async (page, _ctx, meta) => {
      const board = await readTrelloBoard(page, {
        trelloUrl: links.trelloUrl,
        boardId: links.trelloBoardId,
        includeDesc: true,
        sessionMode: meta?.mode || '',
      });
      const card = board.cards.find((c: any) => extractCardTaskIds(c).includes(cleanId));
      if (!card) return { found: false, listName: '', card: null };
      const fullCard = await readTrelloCardFull(page, card);
      return { found: true, listName: card.listName || '', card: fullCard };
    });

    return finalizeTrelloLookup({ cleanId, ...res, pacxRoot, taskDir, reportDir, statusFile, source: 'chrome', allowInProgress });
  } catch (err) {
    const apiHit = await tryApiLookup();
    if (apiHit) {
      return finalizeTrelloLookup({
        cleanId,
        ...apiHit,
        pacxRoot,
        taskDir,
        reportDir,
        statusFile,
        source: 'trello-claude-bot-api-fallback',
        allowInProgress,
      });
    }
    const reason = String(err?.message || err).split(/\r?\n/)[0].slice(0, 220);
    const status = `BLOCKED: Trello not readable (${reason})`;
    fs.writeFileSync(statusFile, status + '\n');
    return { gate1Passed: false, status };
  }
}
