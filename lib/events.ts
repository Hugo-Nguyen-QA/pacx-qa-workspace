/**
 * Normalized Event Ingestion, Deduplication, Ordering & SSE Streaming Service (Phases 3, 7, 8).
 *
 * Normalizes telemetry across all project adapters into the common event schema:
 * {
 *   "eventId": "unique-event-id",
 *   "projectId": "discovered-project-id",
 *   "agentId": "actual-agent-id",
 *   "parentAgentId": null,
 *   "taskId": "actual-task-id",
 *   "workflowId": "actual-workflow-id",
 *   "eventType": "task_started",
 *   "status": "working",
 *   "timestamp": "ISO-8601",
 *   "source": "actual-event-source",
 *   "message": "Actual execution activity",
 *   "metadata": {}
 * }
 */

export const EVENT_TYPES = Object.freeze({
  AGENT_DISCOVERED: 'agent_discovered',
  AGENT_STARTED: 'agent_started',
  AGENT_STOPPED: 'agent_stopped',
  SUBAGENT_SPAWNED: 'subagent_spawned',
  SUBAGENT_COMPLETED: 'subagent_completed',
  TASK_ASSIGNED: 'task_assigned',
  TASK_STARTED: 'task_started',
  TASK_WAITING: 'task_waiting',
  TASK_COMPLETED: 'task_completed',
  TASK_FAILED: 'task_failed',
  TOOL_STARTED: 'tool_started',
  TOOL_COMPLETED: 'tool_completed',
  WORKFLOW_STARTED: 'workflow_started',
  WORKFLOW_COMPLETED: 'workflow_completed',
});

const MAX_EVENTS = 350;
const eventMap = new Map<string, any>(); // eventId -> normalizedEvent
const sseSubscribers = new Set<any>(); // Set<http.ServerResponse>

function emitEvent(ev: any) {
  if (!ev || !ev.eventId) return null;
  if (eventMap.has(ev.eventId)) return eventMap.get(ev.eventId);

  const normalized = {
    eventId: String(ev.eventId),
    projectId: String(ev.projectId || 'pacx-qa-workspace'),
    agentId: String(ev.agentId || 'orchestrator:bot'),
    parentAgentId: ev.parentAgentId ? String(ev.parentAgentId) : null,
    taskId: ev.taskId != null ? String(ev.taskId) : null,
    workflowId: ev.workflowId ? String(ev.workflowId) : null,
    eventType: String(ev.eventType || EVENT_TYPES.TASK_STARTED),
    status: String(ev.status || 'working').toLowerCase(),
    timestamp: ev.timestamp || new Date().toISOString(),
    source: String(ev.source || 'orchestrator'),
    message: String(ev.message || ''),
    metadata: ev.metadata || {},
  };

  eventMap.set(normalized.eventId, normalized);
  if (eventMap.size > MAX_EVENTS) {
    const oldestKey = eventMap.keys().next().value;
    eventMap.delete(oldestKey!);
  }

  // Broadcast to live SSE subscribers
  const payload = `id: ${normalized.eventId}\nevent: telemetry\ndata: ${JSON.stringify(normalized)}\n\n`;
  for (const res of sseSubscribers) {
    try { res.write(payload); } catch { sseSubscribers.delete(res); }
  }
  return normalized;
}

/**
 * Ingests and normalizes real telemetry from all discovered sources into deduplicated, ordered events.
 */
export function ingestTelemetryEvents({
  orchestrator,
  pacxWorkspace,
  authBot,
  trelloBot,
  devWatch,
  agentRegistry,
  workflows,
}: Record<string, any>) {
  // 1. Agent discovery events
  for (const agent of agentRegistry.activeAgents || []) {
    if (agent.type === 'SPECIALIST_TEMPLATE' && agent.status === 'IDLE') continue;
    emitEvent({
      eventId: `disc:${agent.id}`,
      projectId: 'pacx-qa-workspace',
      agentId: agent.id,
      parentAgentId: agent.parentAgentId || null,
      taskId: agent.currentTask || null,
      workflowId: agent.currentTask ? `wf:task:${agent.currentTask}` : null,
      eventType: agent.type === 'SUBAGENT' ? EVENT_TYPES.SUBAGENT_SPAWNED : EVENT_TYPES.AGENT_DISCOVERED,
      status: String(agent.status || 'IDLE').toLowerCase(),
      timestamp: agent.firstSeenAt || agent.startedAt || new Date().toISOString(),
      source: agent.type === 'COMPANION_BOT' ? agent.shortName : 'agent-registry',
      message: `${agent.type === 'SUBAGENT' ? 'Subagent spawned' : 'Agent discovered'}: ${agent.name} (${agent.role})`,
      metadata: {
        role: agent.role,
        ai: agent.ai,
        slot: agent.slot,
        pid: agent.pid,
      },
    });

    // Emit tool invocation events from active subagent transcripts
    for (const te of agent.toolEvents || []) {
      emitEvent({
        eventId: `tool:${agent.id}:${te.id}`,
        projectId: 'pacx-qa-workspace',
        agentId: agent.id,
        parentAgentId: agent.parentAgentId || 'orchestrator:bot',
        taskId: agent.currentTask || null,
        workflowId: agent.currentTask ? `wf:task:${agent.currentTask}` : null,
        eventType: agent.status === 'COMPLETED' ? EVENT_TYPES.TOOL_COMPLETED : EVENT_TYPES.TOOL_STARTED,
        status: String(agent.status || 'PROCESSING').toLowerCase(),
        timestamp: te.timestamp,
        source: `transcript:${agent.jobKey}.claude.jsonl`,
        message: `Tool invoked by ${agent.shortName}: ${te.summary}`,
        metadata: {
          toolName: te.toolName,
          summary: te.summary,
          raw: te,
        },
      });
    }
  }

  // 2. Parse orchestrator bot.log lines into structured lifecycle events
  for (const line of orchestrator.botLogLines || []) {
    // Format: 2026-11-11T... [s1234] [350] start plan ai=claude:opus pid=5678 slot=session-0,browser-0
    const m = /^(\S+)\s+\[([^\]]+)\]\s+\[([^\]]+)\]\s+(.+)$/.exec(line);
    if (!m) continue;
    const [, ts, sess, taskId, body] = m;
    const wfId = `wf:task:${taskId}`;

    const startMatch = /^start\s+(\S+)\s+ai=(\S+)\s+pid=(\d+)\s+slot=(\S+)/.exec(body);
    if (startMatch) {
      const [, jobKey, aiSpec, pid, slot] = startMatch;
      emitEvent({
        eventId: `log:start:${ts}:${taskId}:${jobKey}:${pid}`,
        projectId: 'pacx-qa-workspace',
        agentId: `subagent:${taskId}:${jobKey}`,
        parentAgentId: 'orchestrator:bot',
        taskId,
        workflowId: wfId,
        eventType: EVENT_TYPES.TASK_STARTED,
        status: 'working',
        timestamp: ts,
        source: 'logs/bot.log',
        message: `[#${taskId}] Subagent ${jobKey} started execution (${aiSpec}, PID ${pid}, slot ${slot})`,
        metadata: { session: sess, jobKey, ai: aiSpec, pid: Number(pid), slot, raw: line },
      });
      continue;
    }

    const endMatch = /^end\s+(\S+)\s+->\s+(.+)$/.exec(body);
    if (endMatch) {
      const [, jobKey, resultStr] = endMatch;
      const isDone = resultStr.startsWith('DONE');
      const isBlocked = /^(BLOCKED|NEED_)/.test(resultStr);
      emitEvent({
        eventId: `log:end:${ts}:${taskId}:${jobKey}`,
        projectId: 'pacx-qa-workspace',
        agentId: `subagent:${taskId}:${jobKey}`,
        parentAgentId: 'orchestrator:bot',
        taskId,
        workflowId: wfId,
        eventType: isDone
          ? EVENT_TYPES.SUBAGENT_COMPLETED
          : isBlocked
            ? EVENT_TYPES.TASK_WAITING
            : EVENT_TYPES.TASK_FAILED,
        status: isDone ? 'completed' : isBlocked ? 'blocked' : 'failed',
        timestamp: ts,
        source: 'logs/bot.log',
        message: `[#${taskId}] Subagent ${jobKey} finished -> ${resultStr}`,
        metadata: { session: sess, jobKey, result: resultStr, raw: line },
      });
      continue;
    }

    const haltMatch = /^HALT\s+(\S+):\s+(.+)$/.exec(body);
    if (haltMatch) {
      const [, haltState, reason] = haltMatch;
      const isWait = /^WAITING_|^NEED_/.test(haltState);
      emitEvent({
        eventId: `log:halt:${ts}:${taskId}:${haltState}`,
        projectId: 'pacx-qa-workspace',
        agentId: isWait ? 'human:hugo' : 'orchestrator:bot',
        parentAgentId: 'orchestrator:bot',
        taskId,
        workflowId: wfId,
        eventType: isWait ? EVENT_TYPES.TASK_WAITING : EVENT_TYPES.TASK_FAILED,
        status: isWait ? 'waiting' : 'blocked',
        timestamp: ts,
        source: 'logs/bot.log',
        message: `[#${taskId}] Pipeline stage ${haltState}: ${reason}`,
        metadata: { session: sess, haltState, reason, raw: line },
      });
      continue;
    }

    const approveMatch = /^approve\s+(\S+)\s+recorded/.exec(body);
    if (approveMatch) {
      emitEvent({
        eventId: `log:approve:${ts}:${taskId}:${approveMatch[1]}`,
        projectId: 'pacx-qa-workspace',
        agentId: 'human:hugo',
        parentAgentId: null,
        taskId,
        workflowId: wfId,
        eventType: EVENT_TYPES.TASK_ASSIGNED,
        status: 'completed',
        timestamp: ts,
        source: 'gates',
        message: `[#${taskId}] Hugo approved gate '${approveMatch[1]}'`,
        metadata: { gate: approveMatch[1], raw: line },
      });
      continue;
    }

    emitEvent({
      eventId: `log:info:${ts}:${taskId}:${body.slice(0, 32)}`,
      projectId: 'pacx-qa-workspace',
      agentId: 'orchestrator:bot',
      parentAgentId: null,
      taskId,
      workflowId: wfId,
      eventType: EVENT_TYPES.AGENT_STARTED,
      status: 'working',
      timestamp: ts,
      source: 'logs/bot.log',
      message: `[#${taskId}] ${body}`,
      metadata: { session: sess, raw: line },
    });
  }

  // 3. Ingest canonical PACX workspace activity-log.md events
  for (const act of pacxWorkspace.workspaceActivity || []) {
    const isClose = /close-task|CLOSED/i.test(act.summary);
    emitEvent({
      eventId: `pacx-act:${act.timestamp}:${act.taskId}:${act.mode}:${act.summary.slice(0, 24)}`,
      projectId: 'pacx-rulebook',
      agentId: act.actor === 'Claude' ? `subagent:${act.taskId}:canonical-lead` : 'scheduler:morning',
      parentAgentId: 'orchestrator:bot',
      taskId: act.taskId !== '-' ? act.taskId : null,
      workflowId: act.taskId !== '-' ? `wf:canonical:${act.taskId}` : 'wf:morning-health-triage',
      eventType: isClose ? EVENT_TYPES.WORKFLOW_COMPLETED : EVENT_TYPES.TASK_COMPLETED,
      status: isClose ? 'completed' : 'working',
      timestamp: act.timestamp,
      source: 'outputs/reports/_workspace/activity-log.md',
      message: `[${act.mode}${act.taskId !== '-' ? ' #' + act.taskId : ''}] ${act.summary.slice(0, 140)}`,
      metadata: { raw: act },
    });
  }

  // 4. Ingest pacx-auth-bot matrix & gateway-intel events
  if (authBot.available && authBot.matrix?.generatedAt) {
    const m = authBot.matrix;
    emitEvent({
      eventId: `authbot:matrix:${m.generatedAt}`,
      projectId: 'pacx-auth-bot',
      agentId: 'bot:pacx-auth-bot',
      parentAgentId: 'orchestrator:bot',
      taskId: 'matrix',
      workflowId: 'wf:auth-smoke-matrix',
      eventType: m.overall === 'PASS' ? EVENT_TYPES.WORKFLOW_COMPLETED : EVENT_TYPES.TASK_FAILED,
      status: m.overall === 'PASS' ? 'completed' : m.overall === 'BLOCKED' ? 'blocked' : 'failed',
      timestamp: m.generatedAt,
      source: 'pacx-auth-bot:reports/latest-matrix.json',
      message: `4-Site Auth & Payment Matrix completed: ${m.overall} (${m.counts?.pass || 0} Pass, ${m.counts?.fail || 0} Fail, ${m.counts?.blocked || 0} Blocked)`,
      metadata: { counts: m.counts, overall: m.overall },
    });
  }

  // 4b. Ingest pacx-auth-bot site-gateways.json discovery events
  if (authBot.available && authBot.siteGateways) {
    for (const [site, gwInfo] of Object.entries(authBot.siteGateways) as [string, any][]) {
      if (!gwInfo || typeof gwInfo !== 'object') continue;
      const seenAt = gwInfo.seenAt || new Date().toISOString();
      emitEvent({
        eventId: `authbot:gateway:${site}:${gwInfo.gateway}:${seenAt}`,
        projectId: 'pacx-auth-bot',
        agentId: 'bot:pacx-auth-bot',
        parentAgentId: 'orchestrator:bot',
        taskId: `gateway-${site}`,
        workflowId: 'wf:auth-smoke-matrix',
        eventType: EVENT_TYPES.AGENT_DISCOVERED,
        status: 'completed',
        timestamp: seenAt,
        source: 'pacx-auth-bot:data/site-gateways.json',
        message: `Site ${site} payment gateway auto-detected: ${gwInfo.gateway} (${gwInfo.host || '-'}, testMode=${Boolean(gwInfo.testMode)})`,
        metadata: { site, ...gwInfo },
      });
    }
  }

  // 5. Ingest trello-claude-bot commit-smoke events
  if (trelloBot.available && trelloBot.commitSmoke?.runs?.length) {
    for (const run of trelloBot.commitSmoke.runs.slice(0, 5)) {
      if (!run.at) continue;
      emitEvent({
        eventId: `trellobot:commit:${run.sha}:${run.at}`,
        projectId: 'trello-claude-bot',
        agentId: 'bot:trello-claude-bot',
        parentAgentId: 'orchestrator:bot',
        taskId: (run.cards || [])[0] || 'commit-smoke',
        workflowId: 'wf:trello-commit-sync',
        eventType: run.overall === 'PASS' ? EVENT_TYPES.TASK_COMPLETED : EVENT_TYPES.TASK_FAILED,
        status: run.overall === 'PASS' ? 'completed' : 'failed',
        timestamp: run.at,
        source: 'trello-claude-bot:data/commit-smoke.json',
        message: `Commit ${run.sha} (${run.subject.slice(0, 60)}) smoke -> ${run.overall || 'DONE'}`,
        metadata: { raw: run },
      });
    }
  }

  return getOrderedEvents();
}

/**
 * Returns chronologically sorted events (newest first) with optional multi-axis filtering.
 */
export function getOrderedEvents(filters: Record<string, any> = {}) {
  let list = [...eventMap.values()].sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));

  if (filters.projectId && filters.projectId !== 'ALL') {
    list = list.filter((e) => e.projectId === filters.projectId);
  }
  if (filters.workflowId && filters.workflowId !== 'ALL') {
    list = list.filter((e) => e.workflowId === filters.workflowId);
  }
  if (filters.agentId && filters.agentId !== 'ALL') {
    list = list.filter((e) => e.agentId === filters.agentId || e.parentAgentId === filters.agentId);
  }
  if (filters.taskId && filters.taskId !== 'ALL') {
    list = list.filter((e) => String(e.taskId) === String(filters.taskId));
  }
  if (filters.status && filters.status !== 'ALL') {
    list = list.filter((e) => e.status.toUpperCase() === String(filters.status).toUpperCase());
  }
  if (filters.eventType && filters.eventType !== 'ALL') {
    list = list.filter((e) => e.eventType === filters.eventType);
  }
  if (filters.q) {
    const q = String(filters.q).toLowerCase();
    list = list.filter(
      (e) =>
        e.message.toLowerCase().includes(q) ||
        e.agentId.toLowerCase().includes(q) ||
        String(e.taskId || '').toLowerCase().includes(q) ||
        e.eventType.toLowerCase().includes(q)
    );
  }
  return list.slice(0, Number(filters.limit) || 120);
}

/**
 * Attaches an HTTP response as a live Server-Sent Events (SSE) subscriber with reconnection recovery.
 */
export function subscribeEventStream(req: any, res: any) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
  });
  const recent = getOrderedEvents({ limit: 30 }).reverse();
  res.write(`event: connected\ndata: ${JSON.stringify({ reconnectedAt: new Date().toISOString(), bufferedCount: recent.length })}\n\n`);
  for (const ev of recent) {
    res.write(`id: ${ev.eventId}\nevent: telemetry\ndata: ${JSON.stringify(ev)}\n\n`);
  }
  sseSubscribers.add(res);
  req.on('close', () => {
    sseSubscribers.delete(res);
  });
}

let lastTopologySignature: string | null = null;

/**
 * Pushes a full real-time state snapshot to all connected SSE clients when fs.watch or daemon probes detect changes.
 */
export function broadcastStateSnapshot(state: any, triggerSource = 'fs.watch') {
  if (!state) return;
  const sig = state.officeLayout?.topologySignature || null;
  if (sig && lastTopologySignature && sig !== lastTopologySignature) {
    emitEvent({
      eventId: `reorg:${Date.now()}:${sig.slice(0, 32)}`,
      projectId: 'pacx-qa-workspace',
      agentId: 'orchestrator:bot',
      parentAgentId: null,
      taskId: null,
      workflowId: null,
      eventType: EVENT_TYPES.AGENT_DISCOVERED,
      status: 'working',
      timestamp: new Date().toISOString(),
      source: triggerSource,
      message: `3D Office self-organized (${state.officeLayout.rooms.length} rooms, ${state.officeLayout.workstations.length} workstations) on change in ${triggerSource}`,
      metadata: { topologySignature: sig, triggerSource },
    });
  }
  if (sig) lastTopologySignature = sig;

  if (sseSubscribers.size === 0) return;
  const payload = `event: state_snapshot\ndata: ${JSON.stringify(state)}\n\n`;
  for (const res of sseSubscribers) {
    try { res.write(payload); } catch { sseSubscribers.delete(res); }
  }
}
