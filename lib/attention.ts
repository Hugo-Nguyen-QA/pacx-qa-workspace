/**
 * Pure server-side Attention Engine (`buildAttention(state)`).
 * Produces a single prioritized list of actionable items across the entire workspace
 * so Overview ("Hôm nay"), sidebar badges, and alerts share ONE source of truth.
 */

export type AttentionSeverity = 'block' | 'need' | 'watch';

export interface AttentionItem {
  id: string;
  severity: AttentionSeverity;
  area: 'staging' | 'task' | 'bot' | 'doc' | 'system';
  title: string;
  impact: string;
  cause: string;
  since: string | null;
  action: { label: string; href: string };
}

export interface AttentionSummary {
  items: AttentionItem[];
  counts: { block: number; need: number; watch: number; total: number };
  allClear: boolean;
}

const SITES = ['SG', 'MY', 'TH', 'PH'] as const;
const SITE_NAME: Record<string, string> = { SG: 'Singapore', MY: 'Malaysia', TH: 'Thái Lan', PH: 'Philippines' };
const STALE_HOURS = 6;

export function buildAttention(state: Record<string, any> = {}, nowMs = Date.now()): AttentionSummary {
  const items: AttentionItem[] = [];
  const seen = new Set<string>();
  const add = (it: AttentionItem) => {
    if (seen.has(it.id)) return;
    seen.add(it.id);
    items.push(it);
  };

  // 1. Offline companion bots (BLOCK)
  const comp = state.companions || {};
  const ab = comp.authBot || {};
  const tb = comp.trelloBot || {};
  if (ab.daemonOnline === false) {
    add({
      id: 'bot:auth-offline',
      severity: 'block',
      area: 'bot',
      title: 'pacx-auth-bot (:3888) đang offline',
      impact: 'Không tự điền 2FA/Login và không chạy được Smoke/Hồi quy',
      cause: 'Daemon chưa bật hoặc bị dừng',
      since: null,
      action: { label: 'Mở Auth', href: '#auth' },
    });
  }
  if (tb.daemonOnline === false) {
    add({
      id: 'bot:trello-offline',
      severity: 'block',
      area: 'bot',
      title: 'trello-claude-bot (:3000) đang offline',
      impact: 'Không đồng bộ thẻ Trello, không quét commit staging',
      cause: 'Daemon chưa bật hoặc bị dừng',
      since: null,
      action: { label: 'Mở Trello', href: '#trello' },
    });
  }

  // 2. Staging site failures / VPN blocks — grouped by cause so 18 cells become 1 clear item
  const reports = state.reports || {};
  const matrix = reports.authMatrix || null;
  const cells: any[] = Array.isArray(matrix?.cells) ? matrix.cells : [];
  if (cells.length) {
    const vpnBlockedSites: string[] = [];
    for (const site of SITES) {
      const sc = cells.filter((c) => c.site === site);
      if (!sc.length) continue;
      const verifiedFails = sc.filter((c) => c.status === 'FAIL' && c.verified !== false);
      const blockedVpn = sc.filter((c) => c.status === 'BLOCKED' && /vpn|unreachable|không truy cập/i.test(String(c.reason || '')));
      if (blockedVpn.length === sc.length) {
        vpnBlockedSites.push(site);
        continue;
      }
      if (verifiedFails.length) {
        const sample = verifiedFails[0];
        add({
          id: `staging:fail:${site}`,
          severity: 'block',
          area: 'staging',
          title: `Staging ${site} (${SITE_NAME[site]}): ${verifiedFails.length}/${sc.length} luồng lỗi`,
          impact: `Ảnh hưởng kiểm thử ${site} (vd: ${sample.flow || 'core'})`,
          cause: String(sample.reason || 'Lỗi thực thi trên staging').slice(0, 120),
          since: matrix.generatedAt || null,
          action: { label: 'Xem ma trận', href: '#smoke' },
        });
      }
    }
    if (vpnBlockedSites.length) {
      add({
        id: 'staging:vpn-blocked',
        severity: 'block',
        area: 'staging',
        title: `Không truy cập được staging (${vpnBlockedSites.join(', ')})`,
        impact: `Toàn bộ luồng của ${vpnBlockedSites.length} site bị chặn bởi môi trường`,
        cause: 'Có thể chưa bật VPN công ty hoặc staging đang bảo trì',
        since: matrix.generatedAt || null,
        action: { label: 'Kiểm tra lại', href: '#smoke' },
      });
    }
    // Stale matrix warning (> 6h)
    const matAt = matrix.generatedAt ? Date.parse(matrix.generatedAt) : 0;
    if (matAt && (nowMs - matAt) > STALE_HOURS * 3600e3) {
      const hrs = Math.round((nowMs - matAt) / 3600e3);
      add({
        id: 'staging:stale-matrix',
        severity: 'watch',
        area: 'staging',
        title: `Dữ liệu Smoke/Hồi quy đã cũ (${hrs} giờ trước)`,
        impact: 'Kết quả hiển thị có thể không còn phản ánh bản staging mới nhất',
        cause: 'Chưa có lượt quét mới trong 6 giờ qua',
        since: matrix.generatedAt,
        action: { label: 'Chạy Smoke', href: '#smoke' },
      });
    }
  }

  // 3. Pending human decisions / gates (NEED)
  const pending: any[] = Array.isArray(state.pending) ? state.pending : [];
  for (const p of pending.slice(0, 8)) {
    const taskId = String(p.task || '');
    add({
      id: `pending:${taskId}:${p.stage || ''}`,
      severity: 'need',
      area: 'task',
      title: `Task #${taskId}: ${p.what || p.stage || 'chờ duyệt'}`,
      impact: p.advice?.summary ? `Đề xuất: ${p.advice.summary}` : 'Đang tạm dừng chờ bạn xác nhận',
      cause: p.message || 'Cần quyết định thủ công',
      since: p.updatedAt || null,
      action: { label: 'Xử lý', href: '#review' },
    });
  }

  // 4. Chrome sandboxed desktop warning (NEED)
  if (comp.chrome?.sandboxedDesktop) {
    add({
      id: 'system:chrome-desktop',
      severity: 'need',
      area: 'system',
      title: `Dashboard đang chạy trong desktop ẩn (${comp.chrome.sandboxedDesktop})`,
      impact: 'Không mở được cửa sổ Chrome thật (:9222) cho Sheet/Drive',
      cause: 'Bot được khởi động từ terminal nền của IDE',
      since: null,
      action: { label: 'Xem cấu hình', href: '#config' },
    });
  }

  // 5. Pending Doc items waiting for confirmation (NEED)
  const docItems: any[] = Array.isArray(state.docPlan?.items) ? state.docPlan.items : [];
  const docWaiting = docItems.filter((x) => x.status !== 'DONE' && x.status !== 'SKIPPED').length;
  if (docWaiting > 0) {
    add({
      id: 'doc:pending',
      severity: 'need',
      area: 'doc',
      title: `${docWaiting} mục tài liệu chờ xác nhận cập nhật`,
      impact: 'Tài liệu Google Doc chưa phản ánh các thay đổi mới trên staging',
      cause: 'Đã quét xong, chờ bạn tích chọn mục cần AI viết',
      since: state.docPlan?.scannedAt || null,
      action: { label: 'Xem Doc', href: '#doc-plan' },
    });
  }

  // 6. Git backup push errors (WATCH)
  const gb = comp.gitBackup;
  if (gb?.enabled && gb.push && gb.push !== 'ok' && /lỗi|error|fail/i.test(String(gb.push))) {
    add({
      id: 'system:backup-push',
      severity: 'watch',
      area: 'system',
      title: 'Backup Git (pacx-bot-data) gặp lỗi push lần cuối',
      impact: 'Bản sao lưu mới nhất chưa đẩy được lên GitHub',
      cause: String(gb.push).slice(0, 120),
      since: gb.lastAt || null,
      action: { label: 'Xem hệ thống', href: '#automation' },
    });
  }

  // 7. Any remaining local alerts not already represented
  for (const al of (state.alerts || []).slice(0, 4)) {
    const key = `alert:${al.key || al.title || ''}`;
    if (seen.has(key)) continue;
    // Skip duplicate bot-offline alerts if already captured above
    if (/offline/i.test(String(al.title || '')) && (seen.has('bot:auth-offline') || seen.has('bot:trello-offline'))) continue;
    add({
      id: key,
      severity: 'block',
      area: 'system',
      title: String(al.title || 'Cảnh báo hệ thống'),
      impact: String(al.text || ''),
      cause: 'Phát hiện bởi hệ thống giám sát cục bộ',
      since: al.at || null,
      action: { label: 'Kiểm tra', href: '#smoke' },
    });
  }

  const order: Record<AttentionSeverity, number> = { block: 0, need: 1, watch: 2 };
  items.sort((a, b) => order[a.severity] - order[b.severity]);

  const counts = {
    block: items.filter((i) => i.severity === 'block').length,
    need: items.filter((i) => i.severity === 'need').length,
    watch: items.filter((i) => i.severity === 'watch').length,
    total: items.length,
  };
  return { items, counts, allClear: counts.block === 0 && counts.need === 0 };
}
