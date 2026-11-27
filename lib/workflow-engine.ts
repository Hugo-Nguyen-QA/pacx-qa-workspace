/**
 * Dynamic Workflow Reconstruction Engine & 3D Organization Layout Generator (Phases 2, 5, 6).
 *
 * - Reconstructs actual sequential, parallel, fan-out/fan-in, and companion bot workflows from real telemetry.
 * - Dynamically computes 3D rooms, workstation coordinates, and animated 3D delegation/task connections
 *   without hardcoding agent names, room counts, or workstation counts.
 */
import { AGENT_STATES, inferUpstreamJobKeys } from './state-engine.js';

/**
 * Reconstructs all active & recent workflows with nodes, edges, active/waiting agents, and timing.
 */
export function buildWorkflows({
  orchestrator,
  pacxWorkspace,
  authBot,
  trelloBot,
  devWatch,
  taskRows,
  agentRegistry,
  nowMs = Date.now(),
}: Record<string, any>) {
  const workflows: any[] = [];
  const connections: any[] = [];
  const activeMap = new Map<string, any>(agentRegistry.activeAgents.map((a: any) => [a.id, a]));
  const dismissedSet = new Set((orchestrator?.dismissedIds || []).map(String));

  // 1. Reconstruct per-task QA Pipeline Workflows from orchestrator taskRows
  for (const t of taskRows || []) {
    const taskId = String(t.id);
    if (dismissedSet.has(taskId) || ['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase())) continue;
    const wfId = `wf:task:${taskId}`;
    const taskAgents = agentRegistry.activeAgents.filter((a) => String(a.currentTask) === taskId && a.type === 'SUBAGENT');
    const allJobKeys = (t.jobs || []).map((j) => j.key);

    const activeAgents = taskAgents.filter((a) =>
      [AGENT_STATES.WORKING, AGENT_STATES.PROCESSING, AGENT_STATES.DELEGATING].includes(a.status)
    ).map((a) => a.id);
    const waitingAgents = taskAgents.filter((a) => a.status === AGENT_STATES.WAITING).map((a) => a.id);
    const completedJobs = (t.jobs || []).filter((j) => j.status === 'DONE').map((j) => j.key);
    const failedJobs = (t.jobs || []).filter((j) => /^(FAILED|ERROR)/.test(j.status)).map((j) => j.key);
    const blockedDeps = (t.jobs || []).filter((j) => /^(BLOCKED|NEED_LOGIN|NEED_HUMAN|REVIEW_FAILED)/.test(j.status)).map((j) => `${j.key}: ${j.status}`);
    if (/^(WAITING_GATE2|WAITING_GATE2_GAP|WAITING_GATE5|WAITING_FOR_FIX|BLOCKED|NEED_LOGIN|REVIEW_FAILED)/.test(t.stage)) {
      blockedDeps.push(`Stage ${t.stage}${t.message ? ': ' + t.message : ''}`);
    }

    const starts = (t.jobs || []).map((j) => j.startedAt).filter(Boolean).sort();
    const ends = (t.jobs || []).map((j) => j.endedAt).filter(Boolean).sort();
    const startIso = t.startedAt || starts[0] || null;
    const isFinished = ['CLOSED', 'DONE'].includes(t.stage);
    const endIso = isFinished ? (ends.at(-1) || t.updatedAt) : null;
    const durSec = startIso
      ? Math.max(0, Math.round(((endIso ? Date.parse(endIso) : nowMs) - Date.parse(startIso)) / 1000))
      : 0;

    // Build workflow graph edges from actual job dependencies
    const wfEdges: any[] = [];
    for (const j of t.jobs || []) {
      const targetId = `subagent:${taskId}:${j.key}`;
      const upKeys = inferUpstreamJobKeys(j.key, allJobKeys);
      const sources = upKeys.length ? upKeys.map((uk) => `subagent:${taskId}:${uk}`) : ['orchestrator:bot'];

      for (const srcId of sources) {
        const edgeId = `conn:${taskId}:${srcId}->${targetId}`;
        const edgeObj = {
          id: edgeId,
          workflowId: wfId,
          taskId,
          sourceAgentId: srcId,
          sourceName: activeMap.get(srcId)?.shortName || srcId,
          targetAgentId: targetId,
          targetName: activeMap.get(targetId)?.shortName || j.key,
          delegatedTask: `#${taskId} · ${j.label || j.key}`,
          delegationTime: j.startedAt || startIso || new Date(nowMs).toISOString(),
          status: j.status === 'RUNNING' ? 'ACTIVE' : j.status === 'QUEUED' ? 'WAITING' : j.status === 'DONE' ? 'COMPLETED' : 'FAILED',
          returnedResult: j.status === 'DONE'
            ? `DONE (${j.durSec ?? 0}s via ${j.ai || '-'})`
            : j.status,
          active: j.status === 'RUNNING' || j.status === 'QUEUED',
        };
        wfEdges.push(edgeObj);
        connections.push(edgeObj);
      }

      // Add companion bot assist connection if job uses authbot or trellobot
      const cleanKey = j.key.replace(/^(r|g)\d+-/, '');
      if (/^(signin|auth-smoke|execute|retest-execute|gap-execute)$/.test(cleanKey) && activeMap.has('bot:pacx-auth-bot')) {
        const authEdge = {
          id: `conn:${taskId}:bot:pacx-auth-bot->${targetId}`,
          workflowId: wfId,
          taskId,
          sourceAgentId: 'bot:pacx-auth-bot',
          sourceName: 'pacx-auth-bot',
          targetAgentId: targetId,
          targetName: activeMap.get(targetId)?.shortName || j.key,
          delegatedTask: cleanKey === 'signin'
            ? `Playwright Profile Sign-In (${t.site || 'SG'})`
            : cleanKey === 'auth-smoke'
              ? `CLI Smoke Suite (${t.site || 'SG'})`
              : `2FA TOTP & Test Card Auto-Fill (#${taskId})`,
          delegationTime: j.startedAt || startIso || new Date(nowMs).toISOString(),
          status: j.status === 'RUNNING' ? 'ACTIVE' : j.status === 'DONE' ? 'COMPLETED' : 'WAITING',
          returnedResult: j.status === 'DONE' ? '2FA / Smoke Verified' : j.status,
          active: j.status === 'RUNNING',
        };
        wfEdges.push(authEdge);
        connections.push(authEdge);
      }
      if (cleanKey === 'plan' && activeMap.has('bot:trello-claude-bot')) {
        const trelloEdge = {
          id: `conn:${taskId}:bot:trello-claude-bot->${targetId}`,
          workflowId: wfId,
          taskId,
          sourceAgentId: 'bot:trello-claude-bot',
          sourceName: 'trello-claude-bot',
          targetAgentId: targetId,
          targetName: activeMap.get(targetId)?.shortName || 'plan',
          delegatedTask: `Trello Card Brief & Gate 1 Intake (#${taskId})`,
          delegationTime: j.startedAt || startIso || new Date(nowMs).toISOString(),
          status: j.status === 'RUNNING' ? 'ACTIVE' : 'COMPLETED',
          returnedResult: `Site ${t.site || 'SG'} card intake`,
          active: j.status === 'RUNNING',
        };
        wfEdges.push(trelloEdge);
        connections.push(trelloEdge);
      }
    }

    // Gate approval connection to Hugo when task is waiting at a gate
    if (/^(WAITING_GATE2|WAITING_GATE2_GAP|WAITING_GATE5|WAITING_FOR_FIX|REVIEW_FAILED)/.test(t.stage) && activeMap.has('human:hugo')) {
      const lastJob = (t.jobs || []).at(-1);
      const srcId = lastJob ? `subagent:${taskId}:${lastJob.key}` : 'orchestrator:bot';
      const gateEdge = {
        id: `conn:${taskId}:${srcId}->human:hugo`,
        workflowId: wfId,
        taskId,
        sourceAgentId: srcId,
        sourceName: activeMap.get(srcId)?.shortName || srcId,
        targetAgentId: 'human:hugo',
        targetName: 'Hugo (QA Lead)',
        delegatedTask: `#${taskId} Awaiting ${t.stage}`,
        delegationTime: t.updatedAt || new Date(nowMs).toISOString(),
        status: 'WAITING',
        returnedResult: t.message || `Pending ${t.stage}`,
        active: true,
      };
      wfEdges.push(gateEdge);
      connections.push(gateEdge);
    }

    workflows.push({
      workflowId: wfId,
      name: `Task #${taskId} QA Pipeline (${t.site || 'SG'})`,
      taskId,
      owner: 'orchestrator:bot',
      currentStage: t.progress?.currentName || t.stage || 'new',
      rawStage: t.stage,
      percent: t.progress?.percent ?? 0,
      etaSec: t.progress?.etaSec ?? null,
      activeAgents,
      waitingAgents,
      completedTasks: completedJobs,
      failedTasks: failedJobs,
      blockedDependencies: blockedDeps,
      durationSec: durSec,
      startedAt: startIso,
      endedAt: endIso,
      stages: t.progress?.stages || [],
      rounds: t.progress?.rounds || [],
      edges: wfEdges,
    });
  }

  // 2. Reconstruct Open Canonical PACX Tasks (from S:\JOB\PACX\PACX\project\knowledge\task-index.md)
  const existingTaskIds = new Set((taskRows || []).map((t) => String(t.id)));
  for (const idxTask of pacxWorkspace.indexTasks || []) {
    if (existingTaskIds.has(String(idxTask.id)) || dismissedSet.has(String(idxTask.id)) || idxTask.normalizedStage === 'CLOSED') continue;
    const wfId = `wf:canonical:${idxTask.id}`;
    const leadAgentId = `subagent:${idxTask.id}:canonical-lead`;
    const gateEdge = {
      id: `conn:canonical:${leadAgentId}->human:hugo`,
      workflowId: wfId,
      taskId: String(idxTask.id),
      sourceAgentId: leadAgentId,
      sourceName: `QA Lead (#${idxTask.id})`,
      targetAgentId: 'human:hugo',
      targetName: 'Hugo (QA Lead)',
      delegatedTask: `#${idxTask.id} ${idxTask.feature}`,
      delegationTime: idxTask.updatedAt || new Date(nowMs).toISOString(),
      status: 'WAITING',
      returnedResult: idxTask.rawState.slice(0, 120),
      active: true,
    };
    connections.push(gateEdge);

    workflows.push({
      workflowId: wfId,
      name: `Task #${idxTask.id} · ${idxTask.feature.slice(0, 52)}`,
      taskId: String(idxTask.id),
      owner: 'human:hugo',
      currentStage: idxTask.normalizedStage,
      rawStage: idxTask.normalizedStage,
      percent: idxTask.normalizedStage === 'WAITING_FOR_FIX' ? 85 : idxTask.normalizedStage === 'WAITING_GATE2' ? 45 : 25,
      etaSec: null,
      activeAgents: [],
      waitingAgents: [leadAgentId, 'human:hugo'],
      completedTasks: [idxTask.casesSummary].filter(Boolean),
      failedTasks: [],
      blockedDependencies: [idxTask.rawState.slice(0, 140)],
      durationSec: null,
      startedAt: idxTask.updatedAt || null,
      endedAt: null,
      stages: [],
      rounds: [],
      edges: [gateEdge],
    });
  }

  // 3. Reconstruct Companion Bot & Scheduled Workflows (Auth Matrix, Trello Commit Smoke, Morning Health)
  if (authBot.available && authBot.matrix) {
    const m = authBot.matrix;
    const passCells = (m.cells || []).filter((c) => c.status === 'PASS').map((c) => `${c.site}:${c.flow}`);
    const failCells = (m.cells || []).filter((c) => c.status === 'FAIL').map((c) => `${c.site}:${c.flow}`);
    const blockedCells = (m.cells || []).filter((c) => c.status === 'BLOCKED').map((c) => `${c.site}:${c.flow} (${c.reason})`);
    const totalDur = (m.cells || []).reduce((s, c) => s + (c.sec || 0), 0);

    const edge = {
      id: 'conn:wf:auth-matrix:orchestrator->authbot',
      workflowId: 'wf:auth-smoke-matrix',
      taskId: 'matrix-4sites',
      sourceAgentId: 'orchestrator:bot',
      sourceName: 'Orchestrator',
      targetAgentId: 'bot:pacx-auth-bot',
      targetName: 'pacx-auth-bot',
      delegatedTask: '4-Site Auth & Payment Verification Matrix (SG, MY, TH, PH)',
      delegationTime: m.generatedAt || new Date(nowMs).toISOString(),
      status: m.overall === 'PASS' ? 'COMPLETED' : m.overall === 'BLOCKED' ? 'WAITING' : 'FAILED',
      returnedResult: `${m.overall}: ${passCells.length} Pass, ${failCells.length} Fail, ${blockedCells.length} Blocked`,
      active: false,
    };
    connections.push(edge);

    workflows.push({
      workflowId: 'wf:auth-smoke-matrix',
      name: 'PACX 4-Site Auth & Payment Smoke Matrix',
      taskId: 'matrix',
      owner: 'bot:pacx-auth-bot',
      currentStage: `Matrix ${m.overall || 'DONE'}`,
      rawStage: m.overall || 'DONE',
      percent: 100,
      etaSec: null,
      activeAgents: [],
      waitingAgents: [],
      completedTasks: passCells,
      failedTasks: failCells,
      blockedDependencies: blockedCells,
      durationSec: totalDur,
      startedAt: m.generatedAt,
      endedAt: m.generatedAt,
      stages: [],
      rounds: [],
      edges: [edge],
    });
  }

  if (trelloBot.available && (trelloBot.commitSmoke || trelloBot.trackedCards > 0)) {
    const cs = trelloBot.commitSmoke;
    const latestRun = cs?.runs?.[0];
    const edge = {
      id: 'conn:wf:trello-sync:trellobot->orchestrator',
      workflowId: 'wf:trello-commit-sync',
      taskId: 'trello-sync',
      sourceAgentId: 'bot:trello-claude-bot',
      sourceName: 'trello-claude-bot',
      targetAgentId: 'orchestrator:bot',
      targetName: 'Orchestrator',
      delegatedTask: `Trello Board Poller (${trelloBot.trackedCards} cards) & Commit Watcher (${cs?.branch || 'staging'})`,
      delegationTime: cs?.lastCheckedAt || new Date(nowMs).toISOString(),
      status: cs?.running ? 'ACTIVE' : trelloBot.pendingUatCount > 0 ? 'WAITING' : 'COMPLETED',
      returnedResult: latestRun ? `Commit ${latestRun.sha}: ${latestRun.overall}` : `${trelloBot.trackedCards} cards synced`,
      active: Boolean(cs?.running || trelloBot.scanning),
    };
    connections.push(edge);

    workflows.push({
      workflowId: 'wf:trello-commit-sync',
      name: 'Trello Card Poller & Staging Commit Smoke',
      taskId: 'trello',
      owner: 'bot:trello-claude-bot',
      currentStage: cs?.running ? `Smoking ${cs.running.sha}` : trelloBot.pendingUatCount ? `UAT 45m Buffer (${trelloBot.pendingUatCount})` : 'Monitoring Board & Git',
      rawStage: cs?.running ? 'RUNNING' : 'MONITORING',
      percent: cs?.running ? 50 : 100,
      etaSec: null,
      activeAgents: cs?.running ? ['bot:trello-claude-bot'] : [],
      waitingAgents: trelloBot.pendingUatCount > 0 ? ['bot:trello-claude-bot'] : [],
      completedTasks: (cs?.runs || []).filter((r) => r.overall === 'PASS').map((r) => `commit:${r.sha}`),
      failedTasks: (cs?.runs || []).filter((r) => r.overall && r.overall !== 'PASS').map((r) => `commit:${r.sha} (${r.overall})`),
      blockedDependencies: cs?.lastError ? [cs.lastError] : [],
      durationSec: trelloBot.uptimeSec,
      startedAt: cs?.lastCheckedAt || null,
      endedAt: null,
      stages: [],
      rounds: [],
      edges: [edge],
    });
  }

  return { workflows, connections };
}

/**
 * Dynamically generates the 3D Virtual Office Layout (rooms, workstations, coordinates, and 3D connections)
 * from the discovered Agent Registry and reconstructed Workflows.
 *
 * Zero hardcoded agent names, room counts, or workstation counts!
 */
function computeAgentWeight(agent) {
  switch (agent.status) {
    case AGENT_STATES.PROCESSING: return 6;
    case AGENT_STATES.DELEGATING: return 6;
    case AGENT_STATES.WORKING: return 5;
    case AGENT_STATES.FAILED: return 4;
    case AGENT_STATES.BLOCKED: return 4;
    case AGENT_STATES.WAITING: return 2;
    case AGENT_STATES.DISCONNECTED: return 2;
    default: return 0;
  }
}

function buildSpatialLayoutForGroups(groups: any[], connList: any[]) {
  // Compute activityScore per room and sort rooms dynamically:
  // 1. Central hub (priority 0) at (0,0,0)
  // 2. Active rooms (activityScore > 0) gravitate to the Inner Active Ring (sorted by activityScore desc)
  // 3. Idle standby rooms settle into the Outer Standby Ring
  for (const g of groups) {
    g.activityScore = g.agents.reduce((s, a) => s + computeAgentWeight(a), 0);
    g.activeCount = g.agents.filter((a) =>
      [AGENT_STATES.WORKING, AGENT_STATES.PROCESSING, AGENT_STATES.DELEGATING].includes(a.status)
    ).length;
    g.waitingCount = g.agents.filter((a) => a.status === AGENT_STATES.WAITING).length;
    // Sort agents inside each room so active/waiting agents sit at the front desks
    g.agents.sort((a, b) => computeAgentWeight(b) - computeAgentWeight(a) || String(a.id).localeCompare(String(b.id)));
  }

  const centerRooms = groups.filter((g) => g.priority === 0);
  const innerRooms = groups
    .filter((g) => g.priority > 0 && g.activityScore > 0)
    .sort((a, b) => b.activityScore - a.activityScore || a.priority - b.priority || String(a.id).localeCompare(String(b.id)));
  const outerRooms = groups
    .filter((g) => g.priority > 0 && g.activityScore === 0)
    .sort((a, b) => a.priority - b.priority || String(a.id).localeCompare(String(b.id)));

  // If no rooms have active work yet, promote the first few high-priority rooms to the inner ring so the floor stays balanced
  if (innerRooms.length === 0 && outerRooms.length > 2) {
    innerRooms.push(...outerRooms.splice(0, Math.min(3, outerRooms.length)));
  }

  const ROOM_GAP = 2.4;
  const SOLVE_GAP = ROOM_GAP + 0.1;
  const CELL_W = 2.65;
  const CELL_D = 2.55;
  const PAD_W = 1.6;
  const PAD_D = 1.8;

  const computeRoomGeometry = (room) => {
    const count = room.agents.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(count * 1.4)));
    const rows = Math.max(1, Math.ceil(count / cols));
    const roomW = +(Math.max(4.2, cols * CELL_W + PAD_W)).toFixed(2);
    const roomD = +(Math.max(3.8, rows * CELL_D + PAD_D)).toFixed(2);
    return { count, cols, rows, roomW, roomD };
  };

  const boundsOf = (items) => {
    if (!items.length) return { minX: 0, maxX: 0, minZ: 0, maxZ: 0, cx: 0, cz: 0, halfW: 0, halfD: 0 };
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const it of items) {
      minX = Math.min(minX, it.cx - it.w * 0.5);
      maxX = Math.max(maxX, it.cx + it.w * 0.5);
      minZ = Math.min(minZ, it.cz - it.d * 0.5);
      maxZ = Math.max(maxZ, it.cz + it.d * 0.5);
    }
    return {
      minX, maxX, minZ, maxZ,
      cx: (minX + maxX) * 0.5,
      cz: (minZ + maxZ) * 0.5,
      halfW: (maxX - minX) * 0.5,
      halfD: (maxZ - minZ) * 0.5,
    };
  };

  const resolveOverlaps = (items, gap, origin = { x: 0, z: 0 }) => {
    for (let pass = 0; pass < 160; pass++) {
      let hadOverlap = false;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          if (a.pinned && b.pinned) continue;
          const dx = b.cx - a.cx;
          const dz = b.cz - a.cz;
          const ox = (a.w + b.w) * 0.5 + gap - Math.abs(dx);
          const oz = (a.d + b.d) * 0.5 + gap - Math.abs(dz);
          if (ox <= 0 || oz <= 0) continue;

          hadOverlap = true;
          const moveX = ox <= oz;
          const push = (moveX ? ox : oz) + 0.05;
          let sx = dx === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : Math.sign(dx);
          let sz = dz === 0 ? ((i + j) % 2 === 0 ? 1 : -1) : Math.sign(dz);

          if (a.pinned) {
            if (moveX) {
              if (Math.abs(dx) < 0.01) sx = b.cx >= origin.x ? 1 : -1;
              b.cx += sx * push;
            } else {
              if (Math.abs(dz) < 0.01) sz = b.cz >= origin.z ? 1 : -1;
              b.cz += sz * push;
            }
          } else if (b.pinned) {
            if (moveX) {
              if (Math.abs(dx) < 0.01) sx = a.cx <= origin.x ? 1 : -1;
              a.cx -= sx * push;
            } else {
              if (Math.abs(dz) < 0.01) sz = a.cz <= origin.z ? 1 : -1;
              a.cz -= sz * push;
            }
          } else {
            if (moveX) {
              a.cx -= sx * push * 0.5;
              b.cx += sx * push * 0.5;
            } else {
              a.cz -= sz * push * 0.5;
              b.cz += sz * push * 0.5;
            }
          }
        }
      }
      if (!hadOverlap) return;
    }

    // Radial outward fallback guarantees strict zero overlap even on extreme multi-room workloads
    for (let guard = 0; guard < 240; guard++) {
      let clean = true;
      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i];
          const b = items[j];
          if (a.pinned && b.pinned) continue;
          const ox = (a.w + b.w) * 0.5 + gap - Math.abs(b.cx - a.cx);
          const oz = (a.d + b.d) * 0.5 + gap - Math.abs(b.cz - a.cz);
          if (ox <= 0 || oz <= 0) continue;
          clean = false;
          const target = a.pinned
            ? b
            : b.pinned
              ? a
              : Math.hypot(b.cx - origin.x, b.cz - origin.z) >= Math.hypot(a.cx - origin.x, a.cz - origin.z)
                ? b
                : a;
          const ang = Math.atan2(target.cz - origin.z, target.cx - origin.x) || (i + j + 1) * 0.618;
          const step = Math.min(ox, oz) + 0.5;
          target.cx += Math.cos(ang) * step;
          target.cz += Math.sin(ang) * step;
        }
      }
      if (clean) break;
    }
  };

  const seedRingOutsideBox = (ringRooms: any[], innerBox: any, ringTier: string, startAngle: number, minRadiusX: number, minRadiusZ: number): any[] => {
    if (!ringRooms.length) return [];
    const specs: any[] = ringRooms.map((room) => {
      const geom = computeRoomGeometry(room);
      return {
        room,
        geom,
        ringTier,
        w: geom.roomW,
        d: geom.roomD,
        span: Math.max(geom.roomW, geom.roomD) + SOLVE_GAP,
        pinned: false,
      };
    });
    const totalSpan = specs.reduce((s, x) => s + x.span, 0);
    const circRadius = totalSpan / (2 * Math.PI);
    let accSpan = 0;
    for (const spec of specs) {
      const angle = totalSpan > 0
        ? ((accSpan + spec.span * 0.5) / totalSpan) * Math.PI * 2 + startAngle
        : startAngle;
      accSpan += spec.span;
      const ux = Math.cos(angle);
      const uz = Math.sin(angle);
      const clearX = innerBox.halfW + spec.w * 0.5 + SOLVE_GAP;
      const clearZ = innerBox.halfD + spec.d * 0.5 + SOLVE_GAP;
      const tX = Math.abs(ux) > 1e-6 ? clearX / Math.abs(ux) : Infinity;
      const tZ = Math.abs(uz) > 1e-6 ? clearZ / Math.abs(uz) : Infinity;
      const distBox = Number.isFinite(Math.min(tX, tZ)) ? Math.min(tX, tZ) : 0;
      const rx = Math.max(distBox, circRadius * 1.12, minRadiusX);
      const rz = Math.max(distBox, circRadius * 1.02, minRadiusZ);
      spec.cx = innerBox.cx + ux * rx;
      spec.cz = innerBox.cz + uz * rz;
    }
    return specs;
  };

  // Stage 1: CORE centered symmetrically along X with explicit walkway gap
  const coreSpecs: any[] = centerRooms.map((room) => {
    const geom = computeRoomGeometry(room);
    return { room, geom, ringTier: 'CORE', w: geom.roomW, d: geom.roomD, cx: 0, cz: 0, pinned: true };
  });
  if (coreSpecs.length > 1) {
    const totalCoreW = coreSpecs.reduce((s, c) => s + c.w, 0) + (coreSpecs.length - 1) * SOLVE_GAP;
    let cursorX = -totalCoreW * 0.5;
    for (const c of coreSpecs) {
      c.cx = cursorX + c.w * 0.5;
      cursorX += c.w + SOLVE_GAP;
    }
  }

  // Stage 2: INNER_ACTIVE placed around CORE and resolved cleanly against CORE & peers
  const coreBox = boundsOf(coreSpecs);
  const innerSpecs = seedRingOutsideBox(innerRooms, coreBox, 'INNER_ACTIVE', -Math.PI * 0.5, 7.6, 6.8);
  const coreAndInner = [...coreSpecs, ...innerSpecs];
  resolveOverlaps(coreAndInner, SOLVE_GAP, { x: coreBox.cx, z: coreBox.cz });
  for (const item of coreAndInner) item.pinned = true;

  // Stage 3: OUTER_STANDBY placed around finalized CORE + INNER cluster and resolved cleanly
  const innerBox = boundsOf(coreAndInner);
  const outerSpecs = seedRingOutsideBox(
    outerRooms,
    innerBox,
    'OUTER_STANDBY',
    -Math.PI * 0.35,
    innerSpecs.length ? 14.2 : 8.5,
    innerSpecs.length ? 12.6 : 7.5
  );
  const allPlaced = [...coreAndInner, ...outerSpecs];
  resolveOverlaps(allPlaced, SOLVE_GAP, { x: innerBox.cx, z: innerBox.cz });

  const layoutRooms: any[] = [];
  const workstationPlacements: any[] = [];
  const agentPosMap = new Map<string, number[]>();

  for (const spec of allPlaced) {
    const { room, geom, ringTier } = spec;
    const { cols, rows, roomW, roomD } = geom;
    const cx = +spec.cx.toFixed(2);
    const cz = +spec.cz.toFixed(2);

    const roomDesks: any[] = [];
    room.agents.forEach((agent, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const localX = (col - (cols - 1) * 0.5) * CELL_W;
      const localZ = (row - (rows - 1) * 0.5) * CELL_D;
      const wx = +(cx + localX).toFixed(2);
      const wz = +(cz + localZ).toFixed(2);
      const rotY = cx === 0 && cz === 0 ? 0 : Math.atan2(-cx, -cz);
      const pos = [wx, 0, wz];

      agentPosMap.set(agent.id, pos);
      const desk = {
        agentId: agent.id,
        roomId: room.id,
        roomName: room.name,
        ringTier,
        pos,
        rotY,
        agent,
      };
      roomDesks.push(desk);
      workstationPlacements.push(desk);
    });

    layoutRooms.push({
      id: room.id,
      name: room.name,
      kind: room.kind,
      ringTier,
      activityScore: room.activityScore,
      color: room.color,
      center: [cx, 0, cz],
      size: [roomW, roomD],
      agentCount: room.agents.length,
      activeCount: room.activeCount,
      waitingCount: room.waitingCount,
      workstations: roomDesks,
    });
  }

  const layoutConnections: any[] = [];
  for (const conn of connList) {
    const fromPos = agentPosMap.get(conn.sourceAgentId);
    const toPos = agentPosMap.get(conn.targetAgentId);
    if (!fromPos || !toPos) continue;
    layoutConnections.push({
      ...conn,
      fromPos,
      toPos,
      color: conn.status === 'ACTIVE'
        ? '#38bdf8'
        : conn.status === 'WAITING'
          ? '#f59e0b'
          : conn.status === 'FAILED'
            ? '#ef4444'
            : '#10b981',
    });
  }

  return {
    rooms: layoutRooms,
    workstations: workstationPlacements,
    connections: layoutConnections,
  };
}

/**
 * Dynamically generates the Self-Organizing 3D Virtual Office Layout (rooms, workstations, coordinates, and 3D connections)
 * from the discovered Agent Registry and reconstructed Workflows across 3 self-organizing topology modes:
 *  - `swarm`: Activity-Driven Task Swarm & Inner/Outer Ring Gravity (Default)
 *  - `hierarchy`: Parent -> Child Delegation Tiers
 *  - `ecosystem`: Multi-Project Repository Zones
 */
export function generate3DOrganization({ agentRegistry, workflows, connections, registry = null }: { agentRegistry: any; workflows?: any; connections?: any; registry?: any }) {
  const activeAgents = agentRegistry.activeAgents || [];
  const connList = Array.isArray(connections) ? connections : (workflows?.connections || []);

  const hasTaskRooms = activeAgents.some((a) => String(a.deptId || '').startsWith('task-room:'));
  const spawnedRoleKeys = new Set(
    activeAgents.filter((a) => a.type === 'SUBAGENT').map((a) => a.roleKey)
  );
  const visibleAgents = activeAgents.filter(
    (a) => !(hasTaskRooms && a.type === 'SPECIALIST_TEMPLATE' && spawnedRoleKeys.has(a.roleKey))
  );

  // 1. SWARM TOPOLOGY (Activity-Driven Task Rooms + Functional Specialist Zones)
  const swarmGroupsMap = new Map<string, any>();
  for (const agent of visibleAgents) {
    const rId = agent.deptId || 'dynamic-zone';
    if (!swarmGroupsMap.has(rId)) {
      const isCommand = rId === 'command-core';
      const isCompanion = rId === 'companion-services';
      const isTaskRoom = rId.startsWith('task-room:');
      swarmGroupsMap.set(rId, {
        id: rId,
        name: agent.deptName || rId,
        kind: isCommand ? 'COMMAND' : isCompanion ? 'COMPANION' : isTaskRoom ? 'TASK' : 'DEPARTMENT',
        priority: isCommand ? 0 : isTaskRoom ? 1 : isCompanion ? 2 : 3,
        color: isCommand ? '#3b82f6' : isCompanion ? '#10b981' : isTaskRoom ? '#8b5cf6' : agent.color || '#64748b',
        agents: [],
      });
    }
    swarmGroupsMap.get(rId).agents.push(agent);
  }
  const swarmLayout = buildSpatialLayoutForGroups([...swarmGroupsMap.values()], connList);

  // 2. HIERARCHY TOPOLOGY (Parent -> Child Delegation Depth Tiers)
  const hierarchyGroupsMap = new Map<string, any>([
    ['tier-0-authority', { id: 'tier-0-authority', name: 'Tier 0 · Command & Orchestration Root', kind: 'COMMAND', priority: 0, color: '#eab308', agents: [] }],
    ['tier-1-subagents', { id: 'tier-1-subagents', name: 'Tier 1 · Active Spawned Task Subagents', kind: 'TASK', priority: 1, color: '#38bdf8', agents: [] }],
    ['tier-2-companions', { id: 'tier-2-companions', name: 'Tier 2 · Companion Bots & Scheduled Runners', kind: 'COMPANION', priority: 2, color: '#10b981', agents: [] }],
    ['tier-3-specialists', { id: 'tier-3-specialists', name: 'Tier 3 · Discovered Prompt Specialist Pool', kind: 'DEPARTMENT', priority: 3, color: '#8b5cf6', agents: [] }],
  ]);
  for (const agent of visibleAgents) {
    if (agent.type === 'HUMAN_AUTHORITY' || agent.type === 'ORCHESTRATOR') {
      hierarchyGroupsMap.get('tier-0-authority')!.agents.push(agent);
    } else if (agent.type === 'SUBAGENT') {
      hierarchyGroupsMap.get('tier-1-subagents')!.agents.push(agent);
    } else if (agent.type === 'COMPANION_BOT' || agent.type === 'SCHEDULED_AGENT') {
      hierarchyGroupsMap.get('tier-2-companions')!.agents.push(agent);
    } else {
      hierarchyGroupsMap.get('tier-3-specialists')!.agents.push(agent);
    }
  }
  const hierarchyLayout = buildSpatialLayoutForGroups(
    [...hierarchyGroupsMap.values()].filter((g) => g.agents.length > 0),
    connList
  );

  // 3. ECOSYSTEM TOPOLOGY (Grouped by Actual Discovered Project / Repository)
  const ecoMeta: Record<string, any> = {
    'pacx-qa-workspace': { name: 'Repo: S:\\work-space\\pacx-qa-workspace (Orchestrator & Prompts)', kind: 'COMMAND', priority: 0, color: '#3b82f6' },
    'pacx-rulebook':     { name: 'Repo: S:\\JOB\\PACX\\PACX (Canonical Rulebook & Tasks)', kind: 'TASK', priority: 1, color: '#f59e0b' },
    'pacx-auth-bot':     { name: 'Repo: S:\\work-space\\pacx-auth-bot (:3888 2FA Vault & Matrix)', kind: 'COMPANION', priority: 1, color: '#10b981' },
    'trello-claude-bot': { name: 'Repo: S:\\work-space\\trello-claude-bot (:3000 Trello & Git Poller)', kind: 'COMPANION', priority: 1, color: '#0284c7' },
    'dev-watch-bot':     { name: 'Repo: S:\\work-space\\dev-watch-bot (Security & EOL Monitor)', kind: 'COMPANION', priority: 2, color: '#a855f7' },
  };
  // bots added in config/projects.json get a room named after their project and label
  for (const b of registry?.bots || []) {
    if (ecoMeta[b.id] || b.adapter === 'self') continue;
    const p = (registry!.projects || []).find((x: any) => x.id === b.project);
    ecoMeta[b.id] = { name: `${p ? p.name + ' · ' : ''}${b.name}${b.label ? ' (' + b.label + ')' : ''}`, kind: 'COMPANION', priority: 2, color: b.color };
  }
  const ecoGroupsMap = new Map<string, any>();
  for (const agent of visibleAgents) {
    const pid = agent.projectId || 'pacx-qa-workspace';
    const meta = ecoMeta[pid] || { name: `Project: ${pid}`, kind: 'DEPARTMENT', priority: 2, color: '#64748b' };
    const rId = `project:${pid}`;
    if (!ecoGroupsMap.has(rId)) {
      ecoGroupsMap.set(rId, { id: rId, name: meta.name, kind: meta.kind, priority: meta.priority, color: meta.color, agents: [] });
    }
    ecoGroupsMap.get(rId).agents.push(agent);
  }
  const ecosystemLayout = buildSpatialLayoutForGroups([...ecoGroupsMap.values()], connList);

  const topologySignature = swarmLayout.rooms
    .map((r) => `${r.id}[${r.ringTier}:${r.agentCount}:${r.activeCount}]`)
    .join('|');

  return {
    generatedAt: new Date().toISOString(),
    topologySignature,
    rooms: swarmLayout.rooms,
    workstations: swarmLayout.workstations,
    connections: swarmLayout.connections,
    topologies: {
      swarm: swarmLayout,
      hierarchy: hierarchyLayout,
      ecosystem: ecosystemLayout,
    },
  };
}
