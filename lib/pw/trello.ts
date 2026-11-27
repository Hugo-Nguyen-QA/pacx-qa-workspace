/* global document */
/**
 * Shared read-only Trello Playwright helper (Chrome PACX-QA CDP / persistent fallback, 0 AI tokens).
 * Never writes, moves, comments, or calls Trello write endpoints.
 */
declare const document: any;

export function extractCardTaskIds(card: Record<string, any> = {}) {
  const ids = new Set();
  const name = String(card.name || '');
  for (const m of name.matchAll(/#(\d+)/g)) ids.add(m[1]);
  for (const m of name.matchAll(/\bPACX[-_](\d+)\b/gi)) ids.add(m[1]);
  if (card.idShort != null && Number(card.idShort) > 0) ids.add(String(card.idShort));
  return [...ids];
}

const PRIORITY_RULES = [
  { rank: 1, label: 'Critical', re: /^(critical|p0|blocker|urgent)$/i },
  { rank: 2, label: 'High', re: /^(high|p1|important)$/i },
  { rank: 3, label: 'Medium', re: /^(medium|p2|normal)$/i },
  { rank: 4, label: 'Low', re: /^(low|p3|minor)$/i },
  { rank: 5, label: 'TBC/TBD', re: /^(tbc\s*\/?\s*tbd|tbc|tbd)$/i },
  { rank: 6, label: 'Trivial', re: /^(trivial|p4)$/i },
  { rank: 8, label: 'On Hold', re: /^(on\s*hold|hold)$/i },
  { rank: 9, label: 'Postpone', re: /^postpone(d)?$/i },
];
export const DEFAULT_PRIORITY_RANK = 7;

export function normalizeCardLabels(input: any) {
  const raw = Array.isArray(input) ? input : Array.isArray(input?.labels) ? input.labels : [];
  return raw
    .map((l: any) => (typeof l === 'string'
      ? { name: l.trim(), color: '' }
      : { name: String(l?.name || '').trim(), color: String(l?.color || '').trim() }))
    .filter((l: any) => l.name);
}

/**
 * Classifies Trello board label severity so higher-priority tickets run first:
 * Critical (1) > High (2) > Medium (3) > Low (4) > TBC/TBD (5) > Trivial (6) > unlabeled (7) > On Hold (8) > Postpone (9).
 */
export function classifyCardPriority(input: any) {
  const labels = normalizeCardLabels(input);
  let holdMatch: { rank: number; label: string; color: string } | null = null;
  let bestActive: { rank: number; label: string; color: string } | null = null;
  for (const lb of labels) {
    const rule = PRIORITY_RULES.find((r) => r.re.test(lb.name));
    if (!rule) continue;
    const hit = { rank: rule.rank, label: rule.label, color: lb.color };
    if (rule.rank >= 8) {
      if (!holdMatch || hit.rank > holdMatch.rank) holdMatch = hit;
    } else if (!bestActive || hit.rank < bestActive.rank) {
      bestActive = hit;
    }
  }
  const chosen = holdMatch || bestActive || { rank: DEFAULT_PRIORITY_RANK, label: '', color: '' };
  return { ...chosen, labels };
}

/**
 * Navigates to the Trello board in `page` and returns `{ lists, cards, source }`.
 * Uses read-only same-origin Trello API first, with DOM list/card fallback.
 */
export async function readTrelloBoard(page: any, { trelloUrl, boardId, includeDesc = false, sessionMode = '' }: { trelloUrl?: string; boardId?: string; includeDesc?: boolean; sessionMode?: string } = {}) {
  await page.goto(trelloUrl, { waitUntil: 'domcontentloaded', timeout: 25000 });
  const state = await Promise.race([
    page.waitForSelector('[data-testid="list"]', { timeout: 12000 }).then(() => 'board'),
    page.waitForSelector('input[name="username"], #login-form, [data-testid="login-button"], a[href*="/login"]', { timeout: 12000 }).then(() => 'login'),
  ]).catch(() => 'timeout');
  const pageTitle = await page.title().catch(() => '');
  const listCount = await page.locator('[data-testid="list"]').count().catch(() => 0);
  if ((state === 'login' && listCount === 0) || /Error\s*\|\s*Trello/i.test(pageTitle) || /trello\.com\/login|id\.atlassian\.com/i.test(page.url())) {
    if (sessionMode === 'persistent') {
      throw new Error('Chrome PACX-QA (:9222) chưa mở & profile dự phòng (chrome-qa) chưa đăng nhập Trello; mở Chrome PACX-QA hoặc dùng trello-claude-bot :3000');
    }
    throw new Error('Trello not logged in in Chrome PACX-QA');
  }

  let authDenied = false;
  if (boardId) {
    const fields = includeDesc ? 'name,desc,url,shortLink,idShort,idList,labels' : 'name,url,shortLink,idShort,idList,labels';
    const apiData = await page.evaluate(async ({ id, cardFields, withChecklists }) => {
      try {
        const qs = `lists=open&cards=open&card_fields=${cardFields}&list_fields=name${withChecklists ? '&checklists=all' : ''}`;
        const r = await fetch(`/1/boards/${id}?${qs}`, { credentials: 'include' });
        if (r.status === 401 || r.status === 403) return { __authDenied: true };
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    }, { id: boardId, cardFields: fields, withChecklists: includeDesc }).catch(() => null);

    if (apiData?.__authDenied) authDenied = true;
    if (apiData?.lists && apiData?.cards) {
      const listById = Object.fromEntries(apiData.lists.map((l) => [l.id, l.name]));
      const checklistById = Object.fromEntries((apiData.checklists || []).map((cl) => [cl.id, cl]));
      const cards = apiData.cards.map((c) => {
        const checklists = Array.isArray(c.checklists)
          ? c.checklists
          : (c.idChecklists || []).map((cid) => checklistById[cid]).filter(Boolean);
        const pri = classifyCardPriority(c.labels);
        return {
          id: c.id,
          idShort: c.idShort,
          shortLink: c.shortLink,
          name: c.name,
          desc: c.desc || '',
          url: c.url || (c.shortLink ? `https://trello.com/c/${c.shortLink}` : ''),
          listName: listById[c.idList] || '',
          labels: pri.labels,
          priority: pri.label,
          priorityRank: pri.rank,
          checklists,
        };
      });
      const lists = apiData.lists.map((l) => ({
        id: l.id,
        name: l.name,
        cards: cards.filter((c) => c.listName === l.name),
      }));
      return { source: 'trello-api-browser', lists, cards };
    }
  }

  if (authDenied || state === 'timeout') {
    throw new Error(`Trello board not logged in or unreachable (${page.url()}); open Chrome PACX-QA logged into Trello`);
  }
  try {
    await page.waitForSelector('[data-testid="list"]', { timeout: 6000 });
  } catch {
    throw new Error(`Trello board not logged in or unreachable (${page.url()}); open Chrome PACX-QA logged into Trello`);
  }
  const lists = await page.evaluate(() => {
    return [...document.querySelectorAll('[data-testid="list"]')].map((el) => {
      const listName = (el.querySelector('[data-testid="list-name"]')?.textContent || '').trim();
      const cards = [...el.querySelectorAll('[data-testid="trello-card"], [data-testid="list-card"]')].map((c) => {
        const link = c.querySelector('a[href*="/c/"]');
        const name = (c.querySelector('[data-testid="card-name"]')?.textContent || link?.textContent || '').trim();
        return { name, url: link ? link.href : '', listName };
      });
      return { name: listName, cards };
    });
  });
  const cards = lists.flatMap((l) => l.cards);
  if (!cards.length) throw new Error('Trello board rendered 0 cards (not logged in or UI changed)');
  return { source: 'trello-dom', lists, cards };
}

/**
 * Fetches full card details (description + checklists) for one card.
 * Prefers Trello same-origin read-only JSON endpoint; falls back to opening the card URL in DOM.
 */
export async function readTrelloCardFull(page: any, card: any) {
  if (card?.id && card.desc !== undefined && Array.isArray(card.checklists) && card.checklists.length) {
    return card;
  }
  if (card?.shortLink || card?.id) {
    const key = card.shortLink || card.id;
    const full = await page.evaluate(async (k) => {
      try {
        const r = await fetch(`/1/cards/${k}?fields=name,desc,url,shortLink,idShort,idList,labels&checklists=all`, { credentials: 'include' });
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    }, key).catch(() => null);
    if (full?.name) {
      const pri = classifyCardPriority(full.labels);
      return { ...card, ...full, labels: pri.labels, priority: pri.label, priorityRank: pri.rank, listName: card.listName || '' };
    }
  }
  if (card?.url) {
    await page.goto(card.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    await page.waitForTimeout(2500);
    const dom = await page.evaluate(() => {
      const title = (document.querySelector('[data-testid="card-back-title-input"], h2')?.textContent || '').trim();
      const desc = (document.querySelector('[data-testid="description-content-area"], .description-content')?.innerText || '').trim();
      const checklists = [...document.querySelectorAll('[data-testid="checklist-section"], .checklist')].map((sec) => {
        const name = (sec.querySelector('h3, [data-testid="checklist-title"]')?.textContent || 'Checklist').trim();
        const checkItems = [...sec.querySelectorAll('[data-testid="check-item-container"], .checklist-item')].map((it) => {
          const cb = it.querySelector('input[type="checkbox"]');
          const itemName = (it.querySelector('[data-testid="check-item-name"], .checklist-item-details-text')?.textContent || it.textContent || '').trim();
          return { name: itemName, state: cb?.checked ? 'complete' : 'incomplete' };
        });
        return { name, checkItems };
      });
      return { title, desc, checklists };
    });
    return {
      ...card,
      name: dom.title || card.name,
      desc: dom.desc || card.desc || '',
      checklists: dom.checklists?.length ? dom.checklists : (card.checklists || []),
    };
  }
  return card;
}
