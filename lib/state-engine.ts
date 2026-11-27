/**
 * Real-Time Agent State Engine & Dynamic Agent Registry (Phases 2 & 4).
 *
 * Central source of truth for agent discovery, hierarchy, role inference, and real-time state computation.
 * Supports all 11 required states strictly derived from actual telemetry:
 *   IDLE | WORKING | PROCESSING | WAITING | DELEGATING | COMPLETED | FAILED | BLOCKED | PAUSED | DISCONNECTED | UNKNOWN
 */
import path from 'node:path';
import { readSubagentTranscripts } from './adapters.js';
import { genericStatus } from './projects.js';

export const AGENT_STATES = Object.freeze({
  IDLE: 'IDLE',
  WORKING: 'WORKING',
  PROCESSING: 'PROCESSING',
  WAITING: 'WAITING',
  DELEGATING: 'DELEGATING',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  BLOCKED: 'BLOCKED',
  PAUSED: 'PAUSED',
  DISCONNECTED: 'DISCONNECTED',
  UNKNOWN: 'UNKNOWN',
});

/** Persistent in-memory registry across ticks to track discovery, role changes, and archived subagents. */
const registryMemory = {
  discoveredMap: new Map<string, any>(), // agentId -> { firstSeenAt, lastSeenAt, roleHistory, executionHistory, lastSnapshot }
  archivedMap: new Map<string, any>(),   // agentId -> archived agent record
};

/** Infers functional group & specialist role metadata dynamically from a job key or prompt template name. */
export function inferJobClassification(rawKey: any, promptMeta: any = null) {
  const cleanKey = String(rawKey || '').replace(/^(r|g)(\d+)-/, '');
  const roundMatch = /^(r|g)(\d+)-/.exec(String(rawKey || ''));
  const roundPrefix = roundMatch ? (roundMatch[1] === 'r' ? `Retest R${roundMatch[2]}` : `Gap R${roundMatch[2]}`) : null;

  const rules: Array<{ re: RegExp; roleKey: string; roleTitle: string | ((m: RegExpExecArray) => string); deptId: string; deptName: string; color: string; icon: string }> = [
    { re: /^scan-/, roleKey: 'scanner', roleTitle: 'Workspace Scanner', deptId: 'intake-planning', deptName: 'Intake & Triage Zone', color: '#38bdf8', icon: '📡' },
    { re: /^plan-intake$/, roleKey: 'intake-verifier', roleTitle: 'Gate 1 Intake Preparer (0-token)', deptId: 'intake-planning', deptName: 'Intake & Triage Zone', color: '#38bdf8', icon: '📥' },
    { re: /^plan$/, roleKey: 'planner', roleTitle: 'Task Planner & Gate 1 Verifier', deptId: 'intake-planning', deptName: 'Intake & Triage Zone', color: '#38bdf8', icon: '🧭' },
    { re: /^retest-plan$/, roleKey: 'retest-planner', roleTitle: 'Retest Diff Planner', deptId: 'intake-planning', deptName: 'Intake & Triage Zone', color: '#38bdf8', icon: '🔄' },
    { re: /^analyze-merge$/, roleKey: 'analyst-lead', roleTitle: 'Analysis Synthesizer', deptId: 'source-analysis', deptName: 'Source Investigation Lab', color: '#818cf8', icon: '🧬' },
    { re: /^analyze-(.+)$/, roleKey: 'analyst-worker', roleTitle: (m) => `Module Analyst (${m[1]})`, deptId: 'source-analysis', deptName: 'Source Investigation Lab', color: '#818cf8', icon: '🔬' },
    { re: /^cases-merge-fix$/, roleKey: 'designer-fixer', roleTitle: 'Test Case Review Fixer', deptId: 'testcase-design', deptName: 'Test Architecture Studio', color: '#c084fc', icon: '🛠️' },
    { re: /^cases-merge$/, roleKey: 'designer-lead', roleTitle: 'Test Suite Merger & Lane Splitter', deptId: 'testcase-design', deptName: 'Test Architecture Studio', color: '#c084fc', icon: '📐' },
    { re: /^cases-(.+)$/, roleKey: 'designer-worker', roleTitle: (m) => `Partition Designer (${m[1]})`, deptId: 'testcase-design', deptName: 'Test Architecture Studio', color: '#c084fc', icon: '✍️' },
    { re: /^spec-gen$/, roleKey: 'spec-writer', roleTitle: 'Playwright Spec Generator', deptId: 'testcase-design', deptName: 'Test Architecture Studio', color: '#c084fc', icon: '🧪' },
    { re: /^review-cases(-2)?$/, roleKey: 'case-reviewer', roleTitle: (m) => `Independent Case Reviewer${m[1] ? ' (Round 2)' : ''}`, deptId: 'quality-review', deptName: 'Independent Review Chamber', color: '#2dd4bf', icon: '🛡️' },
    { re: /^review-results$/, roleKey: 'result-reviewer', roleTitle: 'Independent Results & Evidence Reviewer', deptId: 'quality-review', deptName: 'Independent Review Chamber', color: '#2dd4bf', icon: '🔍' },
    { re: /^sheet-gap$/, roleKey: 'sheet-gap-scribe', roleTitle: 'Sheet Gap Writer', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📊' },
    { re: /^sheet$/, roleKey: 'sheet-scribe', roleTitle: 'Google Sheet Writer', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📑' },
    { re: /^signin$/, roleKey: 'auth-signin', roleTitle: 'Playwright Session Authenticator', deptId: 'companion-services', deptName: 'Companion Bot & Auth Hub', color: '#10b981', icon: '🔑' },
    { re: /^auth-smoke$/, roleKey: 'auth-smoke', roleTitle: 'Auth & Payment Smoke Runner', deptId: 'companion-services', deptName: 'Companion Bot & Auth Hub', color: '#10b981', icon: '⚡' },
    { re: /^(execute-sf|retest-sf|gap-sf)$/, roleKey: 'executor-pw', roleTitle: 'Storefront Playwright Executor', deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '🎭' },
    { re: /^(execute-publish|retest-publish|gap-publish)$/, roleKey: 'executor-pub', roleTitle: 'Drive Evidence & Sheet Publisher', deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '📤' },
    { re: /^execute$/, roleKey: 'executor-chrome', roleTitle: 'Staging Chrome Executor', deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '🚀' },
    { re: /^retest-execute$/, roleKey: 'executor-retest', roleTitle: 'Staging Retest Executor', deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '🔁' },
    { re: /^gap-execute$/, roleKey: 'executor-gap', roleTitle: 'Approved Gap Case Executor', deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '🎯' },
    { re: /^bug-(\d+)$/, roleKey: 'bug-writer', roleTitle: (m) => `Defect Report Writer (Case #${m[1]})`, deptId: 'audit-defect', deptName: 'Defect & Release Audit Bay', color: '#fb7185', icon: '🐞' },
    { re: /^audit$/, roleKey: 'release-auditor', roleTitle: 'Coverage & Release Gate Auditor', deptId: 'audit-defect', deptName: 'Defect & Release Audit Bay', color: '#fb7185', icon: '📋' },
    { re: /^state$/, roleKey: 'state-scribe', roleTitle: 'PACX Lock & Ledger Scribe', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '🔒' },
    { re: /^doc-pw-publish-/, roleKey: 'doc-pw-publisher', roleTitle: 'Google Doc Playwright Publisher (0-token)', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📝' },
    { re: /^doc-diagrams-/, roleKey: 'doc-mermaid', roleTitle: 'Mermaid Diagram Renderer (0-token)', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📊' },
    { re: /^doc-/, roleKey: 'doc-scribe', roleTitle: 'Official Google Doc Updater (Playbook 07)', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📘' },
    { re: /^close-state-/, roleKey: 'close-scribe', roleTitle: 'Close-Out Ledger Scribe', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '🗄️' },
    { re: /^close-/, roleKey: 'close-auditor', roleTitle: 'Close-Out Proof Verifier & Manifest Builder', deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '🧹' },
  ];

  for (const r of rules) {
    const m = r.re.exec(cleanKey);
    if (m) {
      const baseTitle = typeof r.roleTitle === 'function' ? r.roleTitle(m) : r.roleTitle;
      return {
        roleKey: r.roleKey,
        roleTitle: roundPrefix ? `${roundPrefix} · ${baseTitle}` : baseTitle,
        deptId: r.deptId,
        deptName: r.deptName,
        color: r.color,
        icon: r.icon,
      };
    }
  }

  // Self-organizing semantic fallback: infer department & role from markdown content and tools
  const text = `${promptMeta?.title || ''} ${promptMeta?.summary || ''} ${promptMeta?.rawTextSample || ''}`;
  if (/playwright|chrome|staging|execute|browser/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'staging-execution', deptName: 'Staging Execution Arena', color: '#34d399', icon: '🚀' };
  }
  if (/review|audit|checklist|gate/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'quality-review', deptName: 'Independent Review Chamber', color: '#2dd4bf', icon: '🛡️' };
  }
  if (/test\s*case|csv|partition|scenario/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'testcase-design', deptName: 'Test Architecture Studio', color: '#c084fc', icon: '✍️' };
  }
  if (/source|backend|frontend|module|code|diff/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'source-analysis', deptName: 'Source Investigation Lab', color: '#818cf8', icon: '🔬' };
  }
  if (/sheet|doc|drive|lock|task-index/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'knowledge-scribe', deptName: 'Sheet, Docs & State Registry', color: '#fb923c', icon: '📑' };
  }
  if (/bug|defect|fail/i.test(text)) {
    return { roleKey: cleanKey, roleTitle: promptMeta?.title || cleanKey, deptId: 'audit-defect', deptName: 'Defect & Release Audit Bay', color: '#fb7185', icon: '🐞' };
  }

  return {
    roleKey: cleanKey || 'custom-agent',
    roleTitle: promptMeta?.title || cleanKey || 'Dynamic Subagent',
    deptId: 'dynamic-specialists',
    deptName: 'Dynamic Specialist Zone',
    color: '#60a5fa',
    icon: '🤖',
  };
}

/**
 * Determines the exact 11-state value for a subagent job from real execution evidence.
 */
export function computeSubagentState(job: any, transcriptInfo: any, hasStopFlag: boolean, nowMs = Date.now()) {
  const rawStatus = String(job.status || '').toUpperCase();
  if (hasStopFlag || rawStatus === 'STOPPED') return AGENT_STATES.PAUSED;
  if (rawStatus === 'QUEUED') return AGENT_STATES.WAITING;
  if (rawStatus === 'DONE') return AGENT_STATES.COMPLETED;
  if (/^(BLOCKED|NEED_LOGIN|NEED_HUMAN|REVIEW_FAILED)/.test(rawStatus)) return AGENT_STATES.BLOCKED;
  if (/^(FAILED|ERROR)/.test(rawStatus)) return AGENT_STATES.FAILED;

  if (rawStatus === 'RUNNING') {
    // Check OS process liveness
    if (job.alive === false) {
      return AGENT_STATES.DISCONNECTED;
    }
    const act = transcriptInfo?.activity;
    if (act) {
      if (/^Giao việc cho sub agent/i.test(act.now || '')) {
        return AGENT_STATES.DELEGATING;
      }
      if (act.toolCalls > 0 && !act.finished && (act.idleSec == null || act.idleSec < 60)) {
        return AGENT_STATES.PROCESSING;
      }
      if (act.idleSec != null && act.idleSec > 600 && job.alive === null) {
        return AGENT_STATES.UNKNOWN;
      }
    }
    if (/^gemini/i.test(String(job.ai || ''))) {
      return AGENT_STATES.PROCESSING;
    }
    return AGENT_STATES.WORKING;
  }

  return AGENT_STATES.UNKNOWN;
}

/**
 * Infers the upstream parent job key(s) within a task for a given job key so parent-child and workflow
 * relationships match actual execution in bot.mjs.
 */
export function inferUpstreamJobKeys(jobKey: string, allTaskJobKeys: string[] = []) {
  const m = /^((?:r|g)\d+-)?(.+)$/.exec(String(jobKey || ''));
  const prefix = m?.[1] || '';
  const base = m?.[2] || jobKey;
  const has = (k: string) => allTaskJobKeys.includes(`${prefix}${k}`);

  if (base === 'plan' || base === 'retest-plan' || /^scan-/.test(base)) return [];
  if (/^analyze-(?!merge$)/.test(base)) return has('plan') ? [`${prefix}plan`] : [];
  if (base === 'analyze-merge') {
    const workers = allTaskJobKeys.filter((k) => k.startsWith(`${prefix}analyze-`) && k !== `${prefix}analyze-merge`);
    return workers.length ? workers : (has('plan') ? [`${prefix}plan`] : []);
  }
  if (/^cases-(?!merge)/.test(base)) return has('analyze-merge') ? [`${prefix}analyze-merge`] : [];
  if (base === 'cases-merge') {
    const workers = allTaskJobKeys.filter((k) => k.startsWith(`${prefix}cases-`) && !k.startsWith(`${prefix}cases-merge`));
    return workers.length ? workers : (has('analyze-merge') ? [`${prefix}analyze-merge`] : []);
  }
  if (base === 'review-cases') return has('cases-merge') ? [`${prefix}cases-merge`] : [];
  if (base === 'cases-merge-fix') return has('review-cases') ? [`${prefix}review-cases`] : [];
  if (base === 'review-cases-2') return has('cases-merge-fix') ? [`${prefix}cases-merge-fix`] : [];
  if (base === 'sheet') return has('review-cases-2') ? [`${prefix}review-cases-2`] : has('review-cases') ? [`${prefix}review-cases`] : [];
  if (base === 'spec-gen') return has('sheet') ? [`${prefix}sheet`] : [];
  if (base === 'signin' || base === 'execute') return has('spec-gen') ? [`${prefix}spec-gen`] : has('sheet') ? [`${prefix}sheet`] : [];
  if (base === 'execute-sf') return has('signin') ? [`${prefix}signin`] : (has('spec-gen') ? [`${prefix}spec-gen`] : (has('sheet') ? [`${prefix}sheet`] : []));
  if (base === 'execute-publish') {
    const up: string[] = [];
    if (has('execute-sf')) up.push(`${prefix}execute-sf`);
    if (has('execute')) up.push(`${prefix}execute`);
    if (has('execute-api')) up.push(`${prefix}execute-api`);
    return up;
  }
  if (base === 'retest-execute' || base === 'retest-sf' || base === 'gap-execute' || base === 'gap-sf') return has('retest-plan') ? [`${prefix}retest-plan`] : [];
  if (base === 'retest-publish' || base === 'gap-publish') {
    const up: string[] = [];
    if (has('retest-sf')) up.push(`${prefix}retest-sf`);
    if (has('retest-execute')) up.push(`${prefix}retest-execute`);
    if (has('gap-sf')) up.push(`${prefix}gap-sf`);
    if (has('gap-execute')) up.push(`${prefix}gap-execute`);
    return up;
  }
  if (base === 'review-results' || base === 'auth-smoke') {
    if (has('execute-publish')) return [`${prefix}execute-publish`];
    if (has('retest-publish')) return [`${prefix}retest-publish`];
    if (has('gap-publish')) return [`${prefix}gap-publish`];
    if (has('execute')) return [`${prefix}execute`];
    if (has('retest-execute')) return [`${prefix}retest-execute`];
    if (has('gap-execute')) return [`${prefix}gap-execute`];
    return [];
  }
  if (/^bug-\d+$/.test(base) || base === 'audit') {
    const up: string[] = [];
    if (has('review-results')) up.push(`${prefix}review-results`);
    if (has('auth-smoke')) up.push(`${prefix}auth-smoke`);
    return up;
  }
  if (base === 'state') {
    const bugs = allTaskJobKeys.filter((k) => new RegExp(`^${prefix}bug-\\d+$`).test(k));
    const up = [...bugs];
    if (has('audit')) up.push(`${prefix}audit`);
    return up;
  }
  if (base === 'sheet-gap') return has('state') ? [`${prefix}state`] : [];
  if (/^close-state-/.test(base)) {
    const closeJob = allTaskJobKeys.find((k) => /^close-(?!state-)/.test(k));
    return closeJob ? [closeJob] : [];
  }
  return [];
}

/**
 * Builds the complete, dynamic Agent Registry from all discovered telemetry sources.
 */
export function buildAgentRegistry({
  orchestrator,
  pacxWorkspace,
  authBot,
  trelloBot,
  devWatch,
  registry = null,
  genericProbes = {},
  pendingGates,
  jobLabelFn,
  nowMs = Date.now(),
}: Record<string, any>) {
  const logsDir = path.join(orchestrator.runDir, 'logs');
  const promptByName = Object.fromEntries((orchestrator.promptTemplates || []).map((p: any) => [p.name, p]));
  const currentAgents = new Map<string, any>();

  const registerAgent = (agent: any) => {
    const prev = registryMemory.discoveredMap.get(agent.id);
    const nowIso = new Date(nowMs).toISOString();
    const roleHistory = prev?.roleHistory ? [...prev.roleHistory] : [];
    if (!roleHistory.length || roleHistory.at(-1).role !== agent.role) {
      roleHistory.push({ role: agent.role, ai: agent.ai || '-', at: nowIso });
    }
    const executionHistory = prev?.executionHistory ? [...prev.executionHistory] : [];
    if (agent.currentTask && agent.currentExecution) {
      const lastEntry = executionHistory.at(-1);
      if (!lastEntry || lastEntry.key !== agent.currentExecution || lastEntry.status !== agent.status) {
        executionHistory.push({
          taskId: agent.currentTask,
          key: agent.currentExecution,
          status: agent.status,
          timestamp: agent.updatedAt || nowIso,
          durationSec: agent.durationSec ?? null,
        });
        if (executionHistory.length > 25) executionHistory.shift();
      }
    }
    const inferredProjectId = agent.projectId || (
      agent.id === 'bot:pacx-auth-bot' ? 'pacx-auth-bot'
      : agent.id === 'bot:trello-claude-bot' ? 'trello-claude-bot'
      : agent.id === 'bot:dev-watch-bot' ? 'dev-watch-bot'
      : agent.id.startsWith('bot:') ? agent.id.slice(4)
      : agent.id.startsWith('scheduler:') || agent.roleKey === 'canonical-lead' ? 'pacx-rulebook'
      : 'pacx-qa-workspace'
    );
    const enriched = {
      ...agent,
      projectId: inferredProjectId,
      firstSeenAt: prev?.firstSeenAt || agent.startedAt || nowIso,
      lastSeenAt: nowIso,
      roleHistory,
      executionHistory: agent.executionHistory?.length ? agent.executionHistory : executionHistory,
    };
    registryMemory.discoveredMap.set(agent.id, enriched);
    registryMemory.archivedMap.delete(agent.id);
    currentAgents.set(agent.id, enriched);
    return enriched;
  };

  // 1. Discover Orchestrator Core Engine (`orchestrator:bot`)
  const activeTaskSessions = orchestrator.sessionLocks.filter((s) => s.alive);
  const allRunningSubagents: any[] = [];
  for (const t of orchestrator.rawTasks) {
    for (const [k, j] of Object.entries(t.jobs || {}) as [string, any][]) {
      if (j.status === 'RUNNING' || j.status === 'QUEUED') {
        allRunningSubagents.push({ taskId: String(t.id), key: k, ...j });
      }
    }
  }

  const orchState = allRunningSubagents.some((j) => j.status === 'RUNNING')
    ? AGENT_STATES.DELEGATING
    : allRunningSubagents.some((j) => j.status === 'QUEUED')
      ? AGENT_STATES.WAITING
      : activeTaskSessions.length > 0
        ? AGENT_STATES.WORKING
        : AGENT_STATES.IDLE;

  registerAgent({
    id: 'orchestrator:bot',
    name: 'PACX Core Orchestrator (bot.mjs)',
    shortName: 'Orchestrator',
    type: 'ORCHESTRATOR',
    isPersistent: true,
    isTemporary: false,
    role: 'Multi-Session Pipeline & Semaphore Coordinator',
    deptId: 'command-core',
    deptName: 'Command & Orchestration Core',
    color: '#3b82f6',
    icon: '🎛️',
    parentAgentId: 'human:hugo',
    childAgentIds: [], // populated after all agents are registered
    currentTask: activeTaskSessions.map((s) => `#${s.task}`).join(', ') || (allRunningSubagents[0] ? `#${allRunningSubagents[0].taskId}` : null),
    status: orchState,
    rawStatus: orchState,
    currentExecution: activeTaskSessions.length
      ? `Coordinating ${activeTaskSessions.length} session(s), ${allRunningSubagents.length} active/queued subagent(s)`
      : `Profile: ${orchestrator.profileName} · Semaphores ready (${orchestrator.slots.filter((s) => !s.busy).length}/${orchestrator.slots.length} free)`,
    ai: `Node.js ESM (${orchestrator.profileName} profile)`,
    slot: `PACX LOCK: ${orchestrator.pacxLock?.held ? 'HELD' : 'FREE'}`,
    pid: activeTaskSessions[0]?.pid || process.pid,
    tools: ['spawn(claude)', 'spawn(gemini)', 'file-semaphore', 'withPacxLock'],
    latestActivity: orchestrator.botLogLines.at(-1) || 'Orchestrator ready',
    durationSec: activeTaskSessions[0]?.since ? Math.max(0, Math.round((nowMs - Date.parse(activeTaskSessions[0].since)) / 1000)) : null,
    startedAt: activeTaskSessions[0]?.since || null,
    updatedAt: new Date(nowMs).toISOString(),
    inputs: ['config/bot.json', 'config/ai.json', 'prompts/*.md'],
    outputs: ['state/<ID>.json', 'state/slots/*.lock', 'logs/bot.log'],
    errorInfo: null,
  });

  // 2. Discover Human Gatekeeper Authority (`human:hugo`) from CLAUDE.md & gates
  const hugoWaiting = pendingGates || [];
  const hugoState = hugoWaiting.some((p) => /BLOCKED|ERROR|REVIEW_FAILED/.test(p.stage))
    ? AGENT_STATES.BLOCKED
    : hugoWaiting.length > 0
      ? AGENT_STATES.WAITING
      : AGENT_STATES.IDLE;

  registerAgent({
    id: 'human:hugo',
    name: 'QA Lead Authority (Hugo)',
    shortName: 'Hugo (QA Lead)',
    type: 'HUMAN_AUTHORITY',
    isPersistent: true,
    isTemporary: false,
    role: 'Gate 1, Gate 2, Review Override, Doc Review & Gate 5 Release Authority',
    deptId: 'command-core',
    deptName: 'Command & Orchestration Core',
    color: '#eab308',
    icon: '👑',
    parentAgentId: null,
    childAgentIds: ['orchestrator:bot'],
    currentTask: hugoWaiting.map((p) => `#${p.task}`).join(', ') || null,
    status: hugoState,
    rawStatus: hugoWaiting[0]?.stage || 'READY',
    currentExecution: hugoWaiting[0] ? `#${hugoWaiting[0].task}: ${hugoWaiting[0].what}` : 'Monitoring Release Gates & Task Approvals',
    ai: 'Human Authority (CLAUDE.md §0, §4)',
    slot: hugoWaiting[0]?.cmd || 'gates/*',
    pid: null,
    tools: ['bot approve gate2', 'bot approve gap', 'bot approve review', 'bot approve gate5', 'bot doc', 'bot close'],
    latestActivity: hugoWaiting[0] ? `${hugoWaiting[0].what} (${hugoWaiting[0].cmd || 'manual decision'})` : `Approved gates on disk: ${orchestrator.gates.length}`,
    durationSec: null,
    startedAt: null,
    updatedAt: new Date(nowMs).toISOString(),
    inputs: ['Google Sheet #<ID>', 'outputs/reports/<ID>/report.md', 'outputs/reports/<ID>/review-cases.md'],
    outputs: orchestrator.gates.map((g) => `gates/${g.taskId}.${g.gate}`).slice(-6),
    errorInfo: hugoWaiting.find((p) => /ERROR|BLOCKED|REVIEW_FAILED/.test(p.stage))?.message || null,
  });

  // 3. Discover Watch Scheduler (`scheduler:watch`) & Morning Scheduled Agent (`scheduler:morning`)
  if (orchestrator.watch || pacxWorkspace.scheduledScripts.length > 0) {
    const w = orchestrator.watch;
    const watchState = w
      ? (w.alive ? AGENT_STATES.WORKING : AGENT_STATES.DISCONNECTED)
      : AGENT_STATES.IDLE;
    registerAgent({
      id: 'scheduler:watch',
      name: 'Auto-Watch Daemon (watch.cmd)',
      shortName: 'Watch Daemon',
      type: 'SCHEDULER',
      isPersistent: true,
      isTemporary: false,
      role: 'Periodic 30m Unfinished Task & Retest Scanner',
      deptId: 'command-core',
      deptName: 'Command & Orchestration Core',
      color: '#06b6d4',
      icon: '⏱️',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: w?.alive ? 'watch-loop' : null,
      status: watchState,
      rawStatus: w ? (w.alive ? 'WATCHING' : 'DEAD_LOCK') : 'STANDBY',
      currentExecution: w ? `Last tick: ${w.lastTick || '-'}` : 'Standby (launch via watch.cmd or bot watch)',
      ai: 'node bot.mjs watch',
      slot: 'state/watch.lock',
      pid: w?.pid || null,
      tools: ['autoOnce', 'scan.md'],
      latestActivity: w?.lastTick ? `Last scan tick at ${w.lastTick}` : 'Configured for Mon-Fri 08:00-18:00 ICT',
      durationSec: null,
      startedAt: w?.lastTick || null,
      updatedAt: w?.lastTick || new Date(nowMs).toISOString(),
      inputs: ['config/bot.json (watch)', 'prompts/scan.md'],
      outputs: ['outputs/reports/_scan/*.json'],
      errorInfo: w && !w.alive ? `Stale watch.lock for dead PID ${w.pid}` : null,
    });
  }

  if (pacxWorkspace.scheduledRuns?.length > 0) {
    const latestSched = [...pacxWorkspace.scheduledRuns].sort((a, b) => String(b.lastRunAt).localeCompare(String(a.lastRunAt)))[0];
    registerAgent({
      id: 'scheduler:morning',
      name: 'PACX Scheduled Morning & Health Agent',
      shortName: 'Morning Agent',
      type: 'SCHEDULED_AGENT',
      isPersistent: true,
      isTemporary: false,
      role: 'Playbook 12 Health, Site Crawl, Pre-VPN Probe & Daily Triage (\\PACX-Morning)',
      deptId: 'intake-planning',
      deptName: 'Intake & Triage Zone',
      color: '#14b8a6',
      icon: '🌅',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: '_health / _triage',
      status: AGENT_STATES.IDLE,
      rawStatus: 'COMPLETED_DAILY_RUN',
      currentExecution: latestSched ? `${latestSched.label}: ${latestSched.activity?.now || 'Completed'}` : 'Scheduled 08:55 Mon-Fri',
      ai: latestSched?.activity?.model || 'claude:sonnet (Scheduled)',
      slot: '\\PACX-Morning',
      pid: null,
      tools: ['preflight.ps1', 'site-crawl.ps1', 'render-check.js', 'morning-launcher.ps1'],
      latestActivity: latestSched?.note || latestSched?.activity?.note || `Last run ${latestSched?.lastRunAt || ''}`,
      durationSec: null,
      startedAt: latestSched?.lastRunAt || null,
      updatedAt: latestSched?.lastRunAt || new Date(nowMs).toISOString(),
      inputs: ['tools/scheduled/morning.prompt.md', 'config/staging-matrix.md'],
      outputs: ['outputs/reports/_health/', 'outputs/reports/_triage/', 'outputs/reports/_workspace/morning-last-transcript.jsonl'],
      errorInfo: null,
      executionHistory: pacxWorkspace.scheduledRuns.map((sr) => ({
        taskId: sr.id,
        key: sr.transcriptFile,
        status: 'COMPLETED',
        timestamp: sr.lastRunAt,
        durationSec: null,
      })),
    });
  }

  // 4. Discover Companion Autonomous Bots (`pacx-auth-bot`, `trello-claude-bot`, `dev-watch-bot`)
  if (authBot.available) {
    const authCliJobs = allRunningSubagents.filter((j) => /^(signin|auth-smoke)$/.test(j.key.replace(/^(r|g)\d+-/, '')));
    const chromeExecJobs = allRunningSubagents.filter((j) => /^(execute|retest-execute|gap-execute)$/.test(j.key.replace(/^(r|g)\d+-/, '')) && j.status === 'RUNNING');
    const anyBlockedPreflight = (authBot.preflights || []).some((p) => p.overall === 'BLOCKED');

    let authState: string = AGENT_STATES.IDLE;
    if (authCliJobs.some((j) => j.status === 'RUNNING')) authState = AGENT_STATES.PROCESSING;
    else if (chromeExecJobs.length > 0) authState = AGENT_STATES.WORKING;
    else if (authCliJobs.some((j) => j.status === 'QUEUED')) authState = AGENT_STATES.WAITING;
    else if (anyBlockedPreflight) authState = AGENT_STATES.BLOCKED;
    else if (!authBot.daemonOnline && !authBot.hasCliBuild) authState = AGENT_STATES.DISCONNECTED;

    const gwSummary = (Object.entries(authBot.siteGateways || {}) as [string, any][])
      .map(([site, g]) => `${site}:${g?.gateway || g}`)
      .join(', ');

    registerAgent({
      id: 'bot:pacx-auth-bot',
      name: 'PACX Auth & Payment Bot (:3888)',
      shortName: 'pacx-auth-bot',
      type: 'COMPANION_BOT',
      isPersistent: true,
      isTemporary: false,
      role: '2FA TOTP Vault Engine, Test Card Injector & 4-Site Smoke Matrix Runner',
      deptId: 'companion-services',
      deptName: 'Companion Bot & Auth Hub',
      color: '#10b981',
      icon: '🔐',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: authCliJobs[0]?.taskId ? `#${authCliJobs[0].taskId}` : chromeExecJobs[0]?.taskId ? `#${chromeExecJobs[0].taskId}` : (authBot.matrix ? '4-Site Matrix' : null),
      status: authState,
      rawStatus: authBot.daemonOnline ? 'DAEMON_ONLINE' : 'CLI_EXTENSION_READY',
      currentExecution: authCliJobs[0]
        ? `Running ${authCliJobs[0].key} for #${authCliJobs[0].taskId}`
        : chromeExecJobs[0]
          ? `Assisting Chrome Executor on #${chromeExecJobs[0].taskId} (2FA & Test Cards)`
          : `Vault: ${authBot.accountsCount} 2FA accounts · Gateways: ${gwSummary || 'default'} · Matrix: ${authBot.matrix?.overall || 'Ready'}`,
      ai: `TypeScript Daemon :3888 + Playwright CLI + Chrome MV3 Ext`,
      slot: authBot.daemonOnline ? 'http://127.0.0.1:3888' : 'dist/cli.js',
      pid: null,
      tools: ['TOTP /api/2fa', 'Stripe/Xendit Card Fill', 'Playwright Matrix', 'Gateway Intel', 'Firebase Sync fa-job-2283d'],
      latestActivity: authBot.matrix
        ? `Matrix ${authBot.matrix.overall} (${authBot.matrix.counts?.pass || 0}P/${authBot.matrix.counts?.fail || 0}F/${authBot.matrix.counts?.blocked || 0}B) at ${authBot.matrix.generatedAt || '-'}`
        : `${authBot.accountsCount} accounts synced in Vault`,
      durationSec: authBot.uptimeSec,
      startedAt: authBot.matrix?.generatedAt || null,
      updatedAt: authBot.matrix?.generatedAt || new Date(nowMs).toISOString(),
      inputs: ['data/accounts.json', 'data/test-cards.json', 'data/site-gateways.json'],
      outputs: ['reports/latest-matrix.json', 'reports/gateway-intel.json', 'state/cache/preflight-*.json'],
      errorInfo: anyBlockedPreflight
        ? `Preflight BLOCKED: ${authBot.preflights.find((p) => p.overall === 'BLOCKED')?.reason}`
        : null,
      botMeta: authBot,
    });
  }

  if (trelloBot.available) {
    let trelloState: string = AGENT_STATES.IDLE;
    if (trelloBot.scanning || trelloBot.inFlightCount > 0 || trelloBot.commitSmoke?.running) {
      trelloState = AGENT_STATES.PROCESSING;
    } else if (trelloBot.pendingUatCount > 0 || trelloBot.debounceCount > 0) {
      trelloState = AGENT_STATES.WAITING;
    } else if (trelloBot.commitSmoke?.lastError) {
      trelloState = AGENT_STATES.FAILED;
    }

    registerAgent({
      id: 'bot:trello-claude-bot',
      name: 'Trello-Claude Bot (:3000)',
      shortName: 'trello-claude-bot',
      type: 'COMPANION_BOT',
      isPersistent: true,
      isTemporary: false,
      role: 'Trello Poller/Webhook, Card Brief Parser, Commit Watcher & UAT/Debounce Coordinator',
      deptId: 'companion-services',
      deptName: 'Companion Bot & Auth Hub',
      color: '#0284c7',
      icon: '📋',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: trelloBot.cardBriefs[0]?.taskId ? `#${trelloBot.cardBriefs[0].taskId}` : null,
      status: trelloState,
      rawStatus: trelloBot.daemonOnline ? 'SERVER_ONLINE' : 'DISK_TELEMETRY',
      currentExecution: trelloBot.scanning
        ? `Scanning Trello Board (${trelloBot.inFlightCount} in-flight)`
        : trelloBot.pendingUatCount > 0 || trelloBot.debounceCount > 0
          ? `UAT 45m buffer: ${trelloBot.pendingUatCount} · Failure debounce: ${trelloBot.debounceCount}`
          : `Tracked: ${trelloBot.trackedCards} cards (${trelloBot.totalRuns} test runs)`,
      ai: `Node.js Express :3000 + Git Commit Watcher`,
      slot: trelloBot.daemonOnline ? 'http://127.0.0.1:3000' : 'data/*.json',
      pid: null,
      tools: ['Trello Webhook/Poller', 'card-brief.js', 'commit-watch.js', 'uat-delay.js', 'failure-debounce.js'],
      latestActivity: trelloBot.commitSmoke?.head
        ? `Branch ${trelloBot.commitSmoke.branch} HEAD ${String(trelloBot.commitSmoke.head).slice(0, 8)}`
        : `${trelloBot.trackedCards} Trello cards tracked`,
      durationSec: trelloBot.uptimeSec,
      startedAt: trelloBot.commitSmoke?.lastCheckedAt || null,
      updatedAt: trelloBot.commitSmoke?.lastCheckedAt || new Date(nowMs).toISOString(),
      inputs: ['Trello Board API', 'data/source-mirror.git'],
      outputs: ['data/card-state.json', 'data/card-briefs.json', 'data/commit-smoke.json', 'data/pending-failure-debounce.json'],
      errorInfo: trelloBot.commitSmoke?.lastError || null,
      botMeta: trelloBot,
    });
  }

  if (devWatch.available && devWatch.projects.length > 0) {
    registerAgent({
      id: 'bot:dev-watch-bot',
      name: 'Dev Watch Security Bot (CVE & EOL)',
      shortName: 'dev-watch-bot',
      type: 'COMPANION_BOT',
      isPersistent: true,
      isTemporary: false,
      role: `Multi-Project Dependency CVE & EOL Scanner (${devWatch.projects.map((p) => p.id).join(', ')})`,
      deptId: 'companion-services',
      deptName: 'Companion Bot & Auth Hub',
      color: '#a855f7',
      icon: '🛡️',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: devWatch.projects.map((p) => p.id).join(', '),
      status: AGENT_STATES.IDLE,
      rawStatus: 'SCHEDULED_MONITOR',
      currentExecution: `Monitoring ${devWatch.projects.flatMap((p) => p.items).join(', ')}`,
      ai: 'Python 3 + GitHub Actions + OSV/npm Advisory API',
      slot: 'Mon/Wed/Fri 08:00 ICT',
      pid: null,
      tools: ['npm bulk security advisories', 'api.osv.dev', 'endoflife.date', 'Discord Embed Pager'],
      // last alert day comes from the dedup keys in projects/<p>/state.json; the newest project wins (not just the first one)
      latestActivity: devWatch.lastAlertDay
        ? `Cảnh báo gần nhất ${devWatch.lastAlertDay}: ${devWatch.projects.filter((p) => p.lastAlertDay === devWatch.lastAlertDay).flatMap((p) => p.lastAlertItems).join(', ')}`
        : `Chưa có cảnh báo (${devWatch.projects.reduce((s, p) => s + p.stateKeys, 0)} bản ghi state)`,
      durationSec: null,
      startedAt: devWatch.stateUpdatedAt || devWatch.projects[0]?.updatedAt || null,
      updatedAt: devWatch.stateUpdatedAt || devWatch.projects[0]?.updatedAt || new Date(nowMs).toISOString(),
      inputs: devWatch.projects.map((p) => `projects/${p.id}/config.yaml`),
      outputs: devWatch.projects.map((p) => `projects/${p.id}/state.json`),
      errorInfo: null,
    });
  }

  // 4b. Bots added through config/projects.json (generic adapter): online/offline + activity from their health URL
  for (const b of (registry?.bots || []).filter((x) => x.enabled && x.adapter === 'generic')) {
    const probe = genericProbes[b.id] || null;
    const st = b.port && b.health ? genericStatus(probe) : { state: 'IDLE', activity: '' };
    const project = (registry.projects || []).find((p) => p.id === b.project);
    registerAgent({
      id: `bot:${b.id}`,
      name: b.name + (b.port ? ` (:${b.port})` : ''),
      shortName: b.id,
      type: 'COMPANION_BOT',
      projectId: b.id,
      isPersistent: true,
      isTemporary: false,
      role: b.label || b.description || 'Bot',
      deptId: 'companion-services',
      deptName: 'Companion Bot & Auth Hub',
      color: b.color,
      icon: '',
      parentAgentId: 'orchestrator:bot',
      childAgentIds: [],
      currentTask: project ? project.name : null,
      status: (AGENT_STATES as Record<string, string>)[st.state] || AGENT_STATES.IDLE,
      rawStatus: !b.port ? 'NO_PORT' : probe?.online ? 'SERVER_ONLINE' : 'OFFLINE',
      currentExecution: st.activity || (!b.port ? (b.where || 'không có cổng HTTP') : probe?.online ? 'online' : `không phản hồi http://127.0.0.1:${b.port}${b.health || ''}`),
      ai: b.where || (b.port ? `HTTP :${b.port}` : '-'),
      slot: b.port ? `http://127.0.0.1:${b.port}` : (b.where || '-'),
      pid: null,
      tools: [],
      latestActivity: st.activity || (probe?.at ? `Kiểm tra lúc ${probe.at}` : 'chưa kiểm tra'),
      durationSec: null,
      startedAt: null,
      updatedAt: probe?.at || new Date(nowMs).toISOString(),
      inputs: [],
      outputs: [],
      errorInfo: b.port && b.health && !probe?.online ? `${b.name} offline (${probe?.error || probe?.status || 'chưa trả lời'})` : null,
    });
  }

  // 5. Discover All Task Subagents (from state/<ID>.json AND canonical PACX reports)
  const stopTaskSet = new Set(orchestrator.gates.filter((g) => g.gate === 'STOP').map((g) => String(g.taskId)));
  const dismissedSet = new Set((orchestrator.dismissedIds || []).map(String));
  const seenTaskIds = new Set();
  const aiAssignMap = {
    ...(orchestrator.aiCfg?.profiles?.[orchestrator.profileName]?.assign || {}),
    ...(orchestrator.aiLocal?.assign || {}),
  };

  for (const t of orchestrator.rawTasks) {
    const taskId = String(t.id);
    seenTaskIds.add(taskId);
    if (dismissedSet.has(taskId)) continue;
    const hasStop = stopTaskSet.has(taskId);
    const jobEntries = Object.entries(t.jobs || {});
    const allJobKeys = jobEntries.map(([k]) => k);
    const taskClosed = ['CLOSED', 'DONE'].includes(String(t.stage || '').toUpperCase());

    for (const [jobKey, j] of jobEntries as [string, any][]) {
      const cls = inferJobClassification(jobKey, promptByName[jobKey]);
      const tr = readSubagentTranscripts(logsDir, taskId, jobKey, j.ai);
      const state = computeSubagentState(j, tr, hasStop, nowMs);
      const upstreamKeys = inferUpstreamJobKeys(jobKey, allJobKeys);
      const parentId = upstreamKeys.length === 1
        ? `subagent:${taskId}:${upstreamKeys[0]}`
        : `orchestrator:bot`;
      const since = j.startedAt || j.queuedAt || t.startedAt || null;
      const endMs = j.endedAt ? Date.parse(j.endedAt) : nowMs;
      const durSec = since ? Math.max(0, Math.round((endMs - Date.parse(since)) / 1000)) : null;

      const cleanJob = jobKey.replace(/^(r|g)\d+-/, '');
      const aiKind = /^analyze-(?!merge)/.test(cleanJob)
        ? 'analyzeWorker'
        : /^cases-(?!merge)/.test(cleanJob)
          ? 'casesWorker'
          : cleanJob.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      const localKindSpec = orchestrator.aiLocal?.assign?.[aiKind];
      const profileKindSpec = aiAssignMap[aiKind];
      const configuredSpec = Array.isArray(localKindSpec || profileKindSpec)
        ? (localKindSpec || profileKindSpec)[0]
        : (localKindSpec || profileKindSpec);

      const agentObj = {
        id: `subagent:${taskId}:${jobKey}`,
        name: `#${taskId} · ${cls.roleTitle}`,
        shortName: `${jobKey} (#${taskId})`,
        type: 'SUBAGENT',
        isPersistent: false,
        isTemporary: true,
        isActiveInScene: !taskClosed && state !== AGENT_STATES.COMPLETED,
        role: cls.roleTitle,
        roleKey: cls.roleKey,
        aiKind,
        deptId: `task-room:${taskId}`,
        deptName: `Task #${taskId} Room (${t.site || 'SG'})`,
        functionalDeptId: cls.deptId,
        functionalDeptName: cls.deptName,
        color: cls.color,
        icon: cls.icon,
        parentAgentId: parentId,
        upstreamAgentIds: upstreamKeys.map((uk) => `subagent:${taskId}:${uk}`),
        childAgentIds: [],
        currentTask: taskId,
        site: t.site || 'SG',
        status: taskClosed && state !== AGENT_STATES.COMPLETED ? AGENT_STATES.PAUSED : state,
        rawStatus: taskClosed ? `CLOSED (${j.status || '-'})` : j.status,
        currentExecution: typeof jobLabelFn === 'function' ? jobLabelFn(jobKey) : jobKey,
        jobKey,
        ai: localKindSpec
          ? (Array.isArray(localKindSpec) ? localKindSpec.join(' → ') : String(localKindSpec))
          : (j.ai || configuredSpec || orchestrator.profileName),
        slot: j.slot || '-',
        pid: j.pid || null,
        botPid: j.botPid || null,
        alive: j.alive ?? null,
        tools: tr.toolEvents.length ? [...new Set(tr.toolEvents.map((e) => e.toolName))] : (tr.activity?.recent || []).slice(0, 4),
        toolEvents: tr.toolEvents,
        latestActivity: tr.activity?.now || (state === AGENT_STATES.COMPLETED ? `Completed (${durSec ?? 0}s)` : state),
        recentActivities: tr.activity?.recent || [],
        turns: tr.activity?.turns || 0,
        toolCalls: tr.activity?.toolCalls || 0,
        telemetryLevel: tr.telemetryLevel,
        durationSec: durSec,
        startedAt: since,
        endedAt: j.endedAt || null,
        updatedAt: j.endedAt || since || new Date(nowMs).toISOString(),
        inputs: [`prompts/${jobKey.replace(/^(r|g)\d+-/, '').replace(/-(?!merge|sf|publish|cases|results|plan|execute|gap).+$/, '-worker')}.md`],
        outputs: [`outputs/reports/${taskId}/orchestrator/${jobKey}.status`, tr.jsonlFile ? `logs/${taskId}/${path.basename(tr.jsonlFile)}` : null].filter(Boolean),
        errorInfo: state === AGENT_STATES.FAILED || state === AGENT_STATES.BLOCKED || state === AGENT_STATES.DISCONNECTED
          ? (tr.errTail || j.status || t.message || 'Execution error')
          : null,
      };

      if (taskClosed || state === AGENT_STATES.COMPLETED) {
        // Temporary subagent has finished execution or its parent task was closed/aborted:
        // archive its record with full execution history while removing it from active 3D desks.
        const prev = registryMemory.discoveredMap.get(agentObj.id);
        const execHist = prev?.executionHistory ? [...prev.executionHistory] : [];
        const finalStat = state === AGENT_STATES.COMPLETED ? AGENT_STATES.COMPLETED : (taskClosed ? 'CLOSED' : state);
        if (!execHist.some((h) => h.key === jobKey && h.status === finalStat)) {
          execHist.push({
            taskId,
            key: jobKey,
            status: finalStat,
            timestamp: j.endedAt || t.updatedAt || new Date(nowMs).toISOString(),
            durationSec: durSec,
          });
        }
        registryMemory.archivedMap.set(agentObj.id, {
          ...agentObj,
          isActiveInScene: false,
          executionHistory: execHist,
          archivedAt: j.endedAt || t.updatedAt || new Date(nowMs).toISOString(),
        });
        registryMemory.discoveredMap.delete(agentObj.id);
      } else {
        registerAgent(agentObj);
      }
    }
  }

  // 6. Also discover open tasks from canonical PACX workspace (e.g. #346 WAITING_FOR_FIX, #2 WAITING_GATE2)
  // when they don't already have an orchestrator state/<ID>.json file
  for (const idxTask of pacxWorkspace.indexTasks || []) {
    if (seenTaskIds.has(String(idxTask.id)) || dismissedSet.has(String(idxTask.id))) continue;
    const isClosed = idxTask.normalizedStage === 'CLOSED';
    const repDir = (pacxWorkspace.reportDirs || []).find((r) => String(r.id) === String(idxTask.id));
    if (!isClosed) {
      const stageStatus = idxTask.normalizedStage === 'WAITING_FOR_FIX' || idxTask.normalizedStage === 'WAITING_GATE2'
        ? AGENT_STATES.WAITING
        : AGENT_STATES.IDLE;
      registerAgent({
        id: `subagent:${idxTask.id}:canonical-lead`,
        name: `#${idxTask.id} · PACX QA Lead Session`,
        shortName: `QA Lead (#${idxTask.id})`,
        type: 'SUBAGENT',
        isPersistent: false,
        isTemporary: true,
        isActiveInScene: true,
        role: `Canonical PACX Task Owner (${idxTask.rawState.slice(0, 48)})`,
        roleKey: 'canonical-lead',
        deptId: `task-room:${idxTask.id}`,
        deptName: `Task #${idxTask.id} Room (${idxTask.sites})`,
        functionalDeptId: 'intake-planning',
        functionalDeptName: 'Intake & Triage Zone',
        color: '#f59e0b',
        icon: '📂',
        parentAgentId: 'orchestrator:bot',
        upstreamAgentIds: ['orchestrator:bot'],
        childAgentIds: [],
        currentTask: String(idxTask.id),
        site: idxTask.sites || 'SG',
        status: stageStatus,
        rawStatus: idxTask.normalizedStage,
        currentExecution: idxTask.feature || `Task #${idxTask.id}`,
        jobKey: 'canonical-lead',
        ai: 'Claude Code (PACX Workspace)',
        slot: 'outputs/reports/' + idxTask.id,
        pid: null,
        tools: repDir?.files || [],
        latestActivity: `${idxTask.rawState.slice(0, 120)}`,
        recentActivities: (repDir?.files || []).map((f) => `Artifact: outputs/reports/${idxTask.id}/${f}`),
        durationSec: null,
        startedAt: idxTask.updatedAt || null,
        updatedAt: idxTask.updatedAt || new Date(nowMs).toISOString(),
        inputs: [`outputs/reports/${idxTask.id}/card.md`],
        outputs: (repDir?.files || []).map((f) => `outputs/reports/${idxTask.id}/${f}`),
        errorInfo: null,
      });
    } else {
      registryMemory.archivedMap.set(`subagent:${idxTask.id}:canonical-lead`, {
        id: `subagent:${idxTask.id}:canonical-lead`,
        name: `#${idxTask.id} · ${idxTask.feature}`,
        shortName: `#${idxTask.id}`,
        type: 'SUBAGENT',
        role: 'Closed PACX Task Record',
        currentTask: String(idxTask.id),
        site: idxTask.sites,
        status: AGENT_STATES.COMPLETED,
        rawStatus: 'CLOSED',
        currentExecution: idxTask.feature,
        latestActivity: idxTask.rawState.slice(0, 140),
        updatedAt: idxTask.updatedAt,
        archivedAt: idxTask.updatedAt,
      });
    }
  }

  // 7. Discover Specialist Prompt Archetypes from prompts/*.md that have no active task instance right now,
  // registering them as dynamic Standby Specialist Stations in the Specialist Pool so any new prompt file added to
  // prompts/*.md is automatically discovered and placed in the office without editing 3D code.
  const aiAssign = orchestrator.aiCfg?.profiles?.[orchestrator.profileName]?.assign || {};

  for (const pt of orchestrator.promptTemplates || []) {
    if (pt.isSharedPartial) continue;
    const cls = inferJobClassification(pt.name, pt);
    // Group worker/merge variants by roleKey only if not already represented, OR expose each discovered prompt template
    const agentId = `template:${pt.name}`;
    const matchingHistory: any[] = [];
    for (const t of orchestrator.rawTasks) {
      for (const [jk, j] of Object.entries(t.jobs || {}) as [string, any][]) {
        if (jk === pt.name || jk.startsWith(pt.name.replace(/-worker$/, '-'))) {
          matchingHistory.push({
            taskId: String(t.id),
            key: jk,
            status: j.status === 'DONE' ? AGENT_STATES.COMPLETED : j.status,
            timestamp: j.endedAt || j.startedAt || null,
            durationSec: j.startedAt && j.endedAt ? Math.round((Date.parse(j.endedAt) - Date.parse(j.startedAt)) / 1000) : null,
          });
        }
      }
    }

    const camelKind = pt.name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const rawChain = orchestrator.aiLocal?.assign?.[camelKind] ?? aiAssign[camelKind] ?? 'claude:sonnet';
    const aiSpec = Array.isArray(rawChain) ? rawChain.join(' → ') : String(rawChain);

    const activeChildren = [...currentAgents.values()].filter(
      (a) => a.type === 'SUBAGENT' && (a.jobKey === pt.name || a.roleKey === cls.roleKey)
    );
    const busyChild = activeChildren.find((a) =>
      [AGENT_STATES.WORKING, AGENT_STATES.PROCESSING, AGENT_STATES.DELEGATING].includes(a.status)
    );
    const waitingChild = activeChildren.find((a) => a.status === AGENT_STATES.WAITING);
    const failedChild = activeChildren.find((a) =>
      [AGENT_STATES.FAILED, AGENT_STATES.BLOCKED, AGENT_STATES.DISCONNECTED].includes(a.status)
    );

    const stationStatus = failedChild
      ? failedChild.status
      : busyChild
        ? busyChild.status
        : waitingChild
          ? AGENT_STATES.WAITING
          : AGENT_STATES.IDLE;

    registerAgent({
      id: agentId,
      name: `${cls.roleTitle} (${pt.name})`,
      shortName: pt.name,
      type: 'SPECIALIST_TEMPLATE',
      isPersistent: true,
      isTemporary: false,
      role: pt.title || cls.roleTitle,
      roleKey: cls.roleKey,
      aiKind: camelKind,
      deptId: cls.deptId,
      deptName: cls.deptName,
      color: cls.color,
      icon: cls.icon,
      parentAgentId: 'orchestrator:bot',
      childAgentIds: activeChildren.map((c) => c.id),
      currentTask: busyChild?.currentTask || waitingChild?.currentTask || null,
      status: stationStatus,
      rawStatus: stationStatus,
      currentExecution: busyChild
        ? `Delegating to ${activeChildren.length} instance(s) on #${busyChild.currentTask}`
        : pt.summary || `Prompt definition: ${pt.file}`,
      ai: aiSpec,
      slot: `timeout: ${orchestrator.aiCfg ? (camelKind in (orchestrator.rawTimeout || {}) ? orchestrator.rawTimeout[camelKind] : '-') : '-'}`,
      pid: busyChild?.pid || null,
      tools: pt.referencedPaths?.length ? pt.referencedPaths : [pt.file],
      latestActivity: busyChild
        ? busyChild.latestActivity
        : matchingHistory.length
          ? `Completed ${matchingHistory.filter((h) => h.status === 'COMPLETED').length}/${matchingHistory.length} historical runs`
          : `Discovered from ${pt.file}`,
      durationSec: busyChild?.durationSec ?? null,
      startedAt: busyChild?.startedAt || null,
      updatedAt: new Date(nowMs).toISOString(),
      inputs: [pt.file, 'prompts/_common.md'],
      outputs: pt.referencedPaths || [],
      errorInfo: failedChild?.errorInfo || null,
      executionHistory: matchingHistory.slice(-15),
    });
  }

  // 8. Archive any previously discovered temporary subagent that is no longer in currentAgents,
  // or purge completely if its task was deleted/dismissed from the machine.
  const allExistingTaskIds = new Set([
    ...orchestrator.rawTasks.map((t) => String(t.id)),
    ...(pacxWorkspace.indexTasks || []).map((t) => String(t.id)),
  ]);
  for (const [id, prev] of registryMemory.discoveredMap.entries()) {
    const tid = prev.currentTask ? String(prev.currentTask) : null;
    if (tid && (dismissedSet.has(tid) || !allExistingTaskIds.has(tid))) {
      registryMemory.discoveredMap.delete(id);
      registryMemory.archivedMap.delete(id);
      continue;
    }
    if (!currentAgents.has(id)) {
      registryMemory.archivedMap.set(id, {
        ...prev,
        status: prev.status === AGENT_STATES.WORKING || prev.status === AGENT_STATES.PROCESSING
          ? AGENT_STATES.COMPLETED
          : prev.status,
        archivedAt: new Date(nowMs).toISOString(),
      });
      registryMemory.discoveredMap.delete(id);
    }
  }
  for (const [id, arch] of registryMemory.archivedMap.entries()) {
    const tid = arch.currentTask ? String(arch.currentTask) : null;
    if (tid && (dismissedSet.has(tid) || !allExistingTaskIds.has(tid))) {
      registryMemory.archivedMap.delete(id);
    }
  }

  // 9. Wire parent -> childAgentIds bi-directionally
  for (const agent of currentAgents.values()) {
    if (agent.parentAgentId && currentAgents.has(agent.parentAgentId)) {
      const parent = currentAgents.get(agent.parentAgentId);
      if (!parent.childAgentIds.includes(agent.id)) {
        parent.childAgentIds.push(agent.id);
      }
    }
  }

  const activeList = [...currentAgents.values()];
  const archivedList = [...registryMemory.archivedMap.values()].slice(-60);

  return {
    activeAgents: activeList,
    archivedAgents: archivedList,
    counts: {
      totalDiscovered: activeList.length + archivedList.length,
      activeInOffice: activeList.length,
      working: activeList.filter((a) => a.status === AGENT_STATES.WORKING).length,
      processing: activeList.filter((a) => a.status === AGENT_STATES.PROCESSING).length,
      delegating: activeList.filter((a) => a.status === AGENT_STATES.DELEGATING).length,
      waiting: activeList.filter((a) => a.status === AGENT_STATES.WAITING).length,
      idle: activeList.filter((a) => a.status === AGENT_STATES.IDLE).length,
      completed: activeList.filter((a) => a.status === AGENT_STATES.COMPLETED).length + archivedList.length,
      failed: activeList.filter((a) => a.status === AGENT_STATES.FAILED).length,
      blocked: activeList.filter((a) => a.status === AGENT_STATES.BLOCKED).length,
      paused: activeList.filter((a) => a.status === AGENT_STATES.PAUSED).length,
      disconnected: activeList.filter((a) => a.status === AGENT_STATES.DISCONNECTED).length,
      unknown: activeList.filter((a) => a.status === AGENT_STATES.UNKNOWN).length,
    },
  };
}
