/**
 * Pure server-side Task View Aggregator (`buildTaskViews(state)`).
 * Unifies bot tasks (`state.tasks`), Trello card briefs, and pending gates
 * into one QA-friendly record per task with pipeline progress and next action.
 */

export interface TaskViewItem {
  id: string;
  title: string;
  site: string;
  trelloList: string;
  trelloUrl: string;
  priority: string;
  priorityRank: number;
  stage: string;
  stepIndex: number;
  steps: string[];
  bucket: 'need' | 'running' | 'fail' | 'done';
  tone: 'need' | 'running' | 'block' | 'pass' | 'env' | 'empty';
  statusLabel: string;
  summary: string;
  nextAction: { label: string; href: string } | null;
  updatedAt: string | null;
}

const PIPELINE_STEPS = ['Plan', 'Phân tích', 'Test case', 'Sheet', 'Chạy test', 'Review', 'Hoàn tất'];

function mapStageToStep(stage: string): number {
  const s = String(stage || '').toUpperCase();
  if (/CLOSED|DONE/.test(s)) return 6;
  if (/GATE_?5|WAITING_FOR_FIX|AUDIT|BUG|STATE/.test(s)) return 5;
  if (/EXEC|RUN|RETEST/.test(s)) return 4;
  if (/SHEET|GATE_?2/.test(s)) return 3;
  if (/CASE/.test(s)) return 2;
  if (/ANALYZE/.test(s)) return 1;
  return 0;
}

export function buildTaskViews(state: Record<string, any> = {}): TaskViewItem[] {
  const byId = new Map<string, TaskViewItem>();
  const pendingById = new Map<string, any>();
  for (const p of (state.pending || [])) {
    if (p?.task != null) pendingById.set(String(p.task), p);
  }

  // 1. Seed from Trello card briefs (if available on state.companions.trelloBot or state.cardBriefs)
  const briefsRaw = state.cardBriefs || state.companions?.trelloBot?.cardBriefs || {};
  const briefs: any[] = Array.isArray(briefsRaw) ? briefsRaw : Object.values(briefsRaw || {});
  for (const b of briefs) {
    const id = String(b?.taskId || '').trim();
    if (!id) continue;
    const list = String(b.list || '');
    const isUat = /uat|staging/i.test(list);
    byId.set(id, {
      id,
      title: String(b.name || `#${id}`).replace(/^\[PACX\]\s*#?\d*\s*[-–]?\s*/i, '').trim() || `Task #${id}`,
      site: Array.isArray(b.sites) && b.sites.length ? b.sites.join(', ') : 'SG',
      trelloList: list || 'Trello',
      trelloUrl: String(b.url || ''),
      priority: String(b.priority || ''),
      priorityRank: Number.isFinite(b.priorityRank) ? b.priorityRank : 7,
      stage: isUat ? 'STAGING_UAT' : 'TRELLO',
      stepIndex: isUat ? 5 : 0,
      steps: PIPELINE_STEPS,
      bucket: isUat ? 'done' : 'running',
      tone: isUat ? 'pass' : 'empty',
      statusLabel: isUat ? 'Sẵn sàng UAT' : (list || 'Trên Trello'),
      summary: b.touchesAuthPayment ? 'Chạm Auth / Thanh toán' : (b.branch ? `Nhánh ${b.branch}` : 'Theo dõi từ Trello'),
      nextAction: b.url ? { label: 'Mở Trello', href: b.url } : { label: 'Xem Trello', href: '#trello' },
      updatedAt: b.updatedAt || null,
    });
  }

  // 2. Merge live QA bot tasks (takes precedence for stage/progress)
  for (const t of (state.tasks || [])) {
    const id = String(t?.id || '').trim();
    if (!id) continue;
    const prev = byId.get(id);
    const stage = String(t.stage || 'UNKNOWN').toUpperCase();
    const pend = pendingById.get(id);
    const isDone = /^(CLOSED|DONE)$/.test(stage);
    const isFail = /FAIL|ERROR/.test(stage);
    const isBlocked = /BLOCKED/.test(stage);
    const isNeed = Boolean(pend) || /GATE|WAITING|NEED_HUMAN|REVIEW/.test(stage);

    const bucket: TaskViewItem['bucket'] = isDone ? 'done' : (isFail || isBlocked) ? 'fail' : isNeed ? 'need' : 'running';
    const tone: TaskViewItem['tone'] = isDone ? 'pass' : isFail ? 'block' : isBlocked ? 'env' : isNeed ? 'need' : 'running';
    const statusLabel = isDone
      ? 'Đạt'
      : isFail
        ? 'Có lỗi'
        : isBlocked
          ? 'Bị chặn bởi môi trường'
          : isNeed
            ? (pend?.what || 'Cần bạn duyệt')
            : 'Đang chạy';

    byId.set(id, {
      id,
      title: prev?.title || t.title || `Task #${id}`,
      site: String(t.site || prev?.site || 'SG'),
      trelloList: prev?.trelloList || '',
      trelloUrl: prev?.trelloUrl || '',
      priority: String(t.priority || prev?.priority || ''),
      priorityRank: Number.isFinite(t.priorityRank) ? t.priorityRank : (prev?.priorityRank ?? 7),
      stage,
      stepIndex: mapStageToStep(stage),
      steps: PIPELINE_STEPS,
      bucket,
      tone,
      statusLabel,
      summary: `${t.done || 0}/${t.total || 0} bước${t.running ? ` · ${t.running} đang chạy` : ''}${t.message ? ` · ${String(t.message).slice(0, 70)}` : ''}`,
      nextAction: isNeed
        ? { label: 'Xử lý ngay', href: '#review' }
        : { label: 'Xem chi tiết', href: '#tasks' },
      updatedAt: t.updatedAt || prev?.updatedAt || null,
    });
  }

  const bucketRank: Record<TaskViewItem['bucket'], number> = { need: 0, fail: 1, running: 2, done: 3 };
  return [...byId.values()].sort((a, b) =>
    (bucketRank[a.bucket] - bucketRank[b.bucket]) ||
    (a.priorityRank - b.priorityRank) ||
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
  );
}
