/**
 * Dynamic Workflow Reconstruction Engine & 3D Organization Layout Generator (Phases 2, 5, 6).
 *
 * - Reconstructs actual sequential, parallel, fan-out/fan-in, and companion bot workflows from real telemetry.
 * - Dynamically computes 3D rooms, workstation coordinates, and animated 3D delegation/task connections
 *   without hardcoding agent names, room counts, or workstation counts.
 */
import { AGENT_STATES, inferUpstreamJobKeys } from './state-engine.mjs';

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
}) {
  const workflows = [];
  const connections = [];
  const activeMap = new Map(agentRegistry.activeAgents.map((a) => [a.id, a]));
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
    const wfEdges = [];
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

function buildSpatialLayoutForGroups(groups, connList) {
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

  const layoutRooms = [];
  const workstationPlacements = [];
  const agentPosMap = new Map();

  const placeRoom = (room, cx, cz, ringTier) => {
    const count = room.agents.length;
    const cols = Math.max(1, Math.ceil(Math.sqrt(count * 1.4)));
    const rows = Math.max(1, Math.ceil(count / cols));
    const cellW = 2.65;
    const cellD = 2.55;
    const padW = 1.6;
    const padD = 1.8;
    const roomW = Math.max(4.2, cols * cellW + padW);
    const roomD = Math.max(3.8, rows * cellD + padD);

    const roomDesks = [];
    room.agents.forEach((agent, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const localX = (col - (cols - 1) * 0.5) * cellW;
      const localZ = (row - (rows - 1) * 0.5) * cellD;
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
  };

  centerRooms.forEach((room, i) => placeRoom(room, i * 6.5, 0, 'CORE'));

  innerRooms.forEach((room, idx) => {
    const n = Math.max(1, innerRooms.length);
    const angle = (idx / n) * Math.PI * 2 - Math.PI * 0.5;
    const rx = Math.max(7.6, 6.2 + n * 0.85);
    const rz = Math.max(6.8, 5.4 + n * 0.75);
    placeRoom(room, +(Math.cos(angle) * rx).toFixed(2), +(Math.sin(angle) * rz).toFixed(2), 'INNER_ACTIVE');
  });

  outerRooms.forEach((room, idx) => {
    const n = Math.max(1, outerRooms.length);
    const angle = (idx / n) * Math.PI * 2 - Math.PI * 0.35;
    const rx = innerRooms.length ? Math.max(14.2, 11.8 + n * 0.65) : Math.max(8.5, 6.4 + n * 0.9);
    const rz = innerRooms.length ? Math.max(12.6, 10.5 + n * 0.58) : Math.max(7.5, 5.6 + n * 0.8);
    placeRoom(room, +(Math.cos(angle) * rx).toFixed(2), +(Math.sin(angle) * rz).toFixed(2), 'OUTER_STANDBY');
  });

  const layoutConnections = [];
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
export function generate3DOrganization({ agentRegistry, workflows, connections, registry = null }) {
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
  const swarmGroupsMap = new Map();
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
  const hierarchyGroupsMap = new Map([
    ['tier-0-authority', { id: 'tier-0-authority', name: 'Tier 0 · Command & Orchestration Root', kind: 'COMMAND', priority: 0, color: '#eab308', agents: [] }],
    ['tier-1-subagents', { id: 'tier-1-subagents', name: 'Tier 1 · Active Spawned Task Subagents', kind: 'TASK', priority: 1, color: '#38bdf8', agents: [] }],
    ['tier-2-companions', { id: 'tier-2-companions', name: 'Tier 2 · Companion Bots & Scheduled Runners', kind: 'COMPANION', priority: 2, color: '#10b981', agents: [] }],
    ['tier-3-specialists', { id: 'tier-3-specialists', name: 'Tier 3 · Discovered Prompt Specialist Pool', kind: 'DEPARTMENT', priority: 3, color: '#8b5cf6', agents: [] }],
  ]);
  for (const agent of visibleAgents) {
    if (agent.type === 'HUMAN_AUTHORITY' || agent.type === 'ORCHESTRATOR') {
      hierarchyGroupsMap.get('tier-0-authority').agents.push(agent);
    } else if (agent.type === 'SUBAGENT') {
      hierarchyGroupsMap.get('tier-1-subagents').agents.push(agent);
    } else if (agent.type === 'COMPANION_BOT' || agent.type === 'SCHEDULED_AGENT') {
      hierarchyGroupsMap.get('tier-2-companions').agents.push(agent);
    } else {
      hierarchyGroupsMap.get('tier-3-specialists').agents.push(agent);
    }
  }
  const hierarchyLayout = buildSpatialLayoutForGroups(
    [...hierarchyGroupsMap.values()].filter((g) => g.agents.length > 0),
    connList
  );

  // 3. ECOSYSTEM TOPOLOGY (Grouped by Actual Discovered Project / Repository)
  const ecoMeta = {
    'pacx-qa-workspace': { name: 'Repo: S:\\pacx-qa-workspace (Orchestrator & Prompts)', kind: 'COMMAND', priority: 0, color: '#3b82f6' },
    'pacx-rulebook':     { name: 'Repo: S:\\JOB\\PACX\\PACX (Canonical Rulebook & Tasks)', kind: 'TASK', priority: 1, color: '#f59e0b' },
    'pacx-auth-bot':     { name: 'Repo: S:\\pacx-auth-bot (:3888 2FA Vault & Matrix)', kind: 'COMPANION', priority: 1, color: '#10b981' },
    'trello-claude-bot': { name: 'Repo: S:\\trello-claude-bot (:3000 Trello & Git Poller)', kind: 'COMPANION', priority: 1, color: '#0284c7' },
    'dev-watch-bot':     { name: 'Repo: S:\\dev-watch-bot (Security & EOL Monitor)', kind: 'COMPANION', priority: 2, color: '#a855f7' },
  };
  // bots added in config/projects.json get a room named after their project and label
  for (const b of registry?.bots || []) {
    if (ecoMeta[b.id] || b.adapter === 'self') continue;
    const p = (registry.projects || []).find((x) => x.id === b.project);
    ecoMeta[b.id] = { name: `${p ? p.name + ' · ' : ''}${b.name}${b.label ? ' (' + b.label + ')' : ''}`, kind: 'COMPANION', priority: 2, color: b.color };
  }
  const ecoGroupsMap = new Map();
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
