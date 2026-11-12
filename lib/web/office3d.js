/**
 * Dynamic 3D Isometric AI Office Engine (Three.js) — Project-Aware Autonomous Workforce.
 *
 * - Generates rooms, workstations, agent avatars, status indicators, and animated task/delegation connections
 *   100% dynamically from the backend Organization Generator (`/api/state` -> `officeLayout`, `agentRegistry`, `workflows`).
 * - Zero hardcoded agent names, room counts, or workstation counts.
 * - Supports all 11 real-time agent states with distinct 3D animations and lighting:
 *   IDLE, WORKING, PROCESSING, WAITING, DELEGATING, COMPLETED, FAILED, BLOCKED, PAUSED, DISCONNECTED, UNKNOWN.
 * - Supports clicking both 3D agents and 3D task connections, plus navigating parent/child/workflow hierarchies.
 * - Optimized for a 16GB RAM Windows workstation (shared geometries/materials, in-place mesh reconciliation, visibility pause).
 */
(function () {
  'use strict';

  var esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  var dur = function (s) {
    if (s == null || isNaN(s)) return '-';
    s = Math.max(0, Math.round(s));
    return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  };
  var fmtTime = function (iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    return isNaN(d.getTime()) ? String(iso) : d.toLocaleString('vi-VN');
  };

  var STATE_META = {
    WORKING:      { hex: 0x3b82f6, css: '#3b82f6', badge: 'b-WORKING',      label: 'WORKING' },
    PROCESSING:   { hex: 0x8b5cf6, css: '#8b5cf6', badge: 'b-PROCESSING',   label: 'PROCESSING' },
    DELEGATING:   { hex: 0x06b6d4, css: '#06b6d4', badge: 'b-DELEGATING',   label: 'DELEGATING' },
    WAITING:      { hex: 0xf59e0b, css: '#f59e0b', badge: 'b-QUEUED',       label: 'WAITING' },
    COMPLETED:    { hex: 0x10b981, css: '#10b981', badge: 'b-COMPLETED',    label: 'COMPLETED' },
    FAILED:       { hex: 0xef4444, css: '#ef4444', badge: 'b-ERROR',        label: 'FAILED' },
    BLOCKED:      { hex: 0xf97316, css: '#f97316', badge: 'b-BLOCKED',      label: 'BLOCKED' },
    PAUSED:       { hex: 0x64748b, css: '#64748b', badge: 'b-PAUSED',       label: 'PAUSED' },
    DISCONNECTED: { hex: 0x991b1b, css: '#f87171', badge: 'b-DISCONNECTED', label: 'DISCONNECTED' },
    IDLE:         { hex: 0x475569, css: '#94a3b8', badge: 'b-IDLE',         label: 'IDLE' },
    UNKNOWN:      { hex: 0x4b5563, css: '#9ca3af', badge: 'b-UNKNOWN',      label: 'UNKNOWN' },
  };

  // Strict separation between LIVE state and isolated DEMO simulation state
  var appMode = 'LIVE'; // 'LIVE' | 'DEMO'
  var topologyMode = 'swarm'; // 'swarm' | 'hierarchy' | 'ecosystem'
  var labelMode = 'active'; // 'active' (default ultra-clean) | 'smart' | 'hidden' | 'full'
  var hoveredAgentId = null;
  var livePayload = null;
  var demoTick = 0;
  var demoTimer = null;

  function resolveActiveLayout(payload) {
    if (!payload || !payload.officeLayout) return { rooms: [], workstations: [], connections: [] };
    if (payload.officeLayout.topologies && payload.officeLayout.topologies[topologyMode]) {
      return payload.officeLayout.topologies[topologyMode];
    }
    return payload.officeLayout;
  }

  // Selection state: can inspect an AGENT, a CONNECTION, or a WORKFLOW
  var selection = {
    kind: 'AGENT', // 'AGENT' | 'CONNECTION' | 'WORKFLOW'
    id: 'orchestrator:bot',
  };

  // Dashboard filters
  var filters = {
    projectId: 'ALL',
    workflowId: 'ALL',
    agentId: 'ALL',
    taskId: 'ALL',
    status: 'ALL',
    q: '',
  };

  /**
   * Builds a strictly isolated synthetic payload when DEMO MODE is active.
   * Never mutates or mixes with livePayload.
   */
  function buildIsolatedDemoPayload(tick) {
    var phase = tick % 4;
    var demoAgents = [
      {
        id: 'demo:human:hugo',
        name: '[DEMO] QA Lead (Hugo)',
        shortName: 'Hugo (Demo)',
        type: 'HUMAN_AUTHORITY',
        role: 'Release & Gate Authority',
        deptId: 'command-core',
        deptName: 'Command & Orchestration Core (Demo)',
        color: '#eab308',
        icon: '👑',
        parentAgentId: null,
        childAgentIds: ['demo:orchestrator:bot'],
        currentTask: 'SIM-901',
        status: phase === 3 ? 'WAITING' : 'IDLE',
        currentExecution: phase === 3 ? 'Reviewing Gate 2 for #SIM-901' : 'Monitoring Synthetic Pipeline',
        ai: 'Human (Simulated)',
        slot: 'gates/SIM-901',
        pid: null,
        tools: ['bot approve gate2', 'bot approve gate5'],
        latestActivity: 'Synthetic Demo Authority',
        durationSec: tick * 3,
        inputs: ['Sheet #SIM-901'],
        outputs: ['gates/SIM-901.gate2.approved'],
        executionHistory: [{ taskId: 'SIM-901', key: 'gate1', status: 'COMPLETED', timestamp: new Date().toISOString(), durationSec: 12 }],
      },
      {
        id: 'demo:orchestrator:bot',
        name: '[DEMO] Core Orchestrator',
        shortName: 'Orchestrator (Demo)',
        type: 'ORCHESTRATOR',
        role: 'Multi-Session Coordinator',
        deptId: 'command-core',
        deptName: 'Command & Orchestration Core (Demo)',
        color: '#3b82f6',
        icon: '🎛️',
        parentAgentId: 'demo:human:hugo',
        childAgentIds: ['demo:sub:901:analyze-auth', 'demo:sub:901:analyze-checkout', 'demo:sub:901:analyze-merge', 'demo:sub:902:execute-sf', 'demo:bot:auth'],
        currentTask: 'SIM-901, SIM-902',
        status: 'DELEGATING',
        currentExecution: 'Delegating parallel workers across #SIM-901 & #SIM-902',
        ai: 'Node.js Orchestrator (Simulated)',
        slot: 'session-0..3',
        pid: 99001,
        tools: ['spawn(claude)', 'spawn(gemini)', 'file-semaphore'],
        latestActivity: 'Spawned 4 synthetic subagents',
        durationSec: 45 + tick * 3,
        inputs: ['config/bot.json'],
        outputs: ['state/SIM-901.json', 'state/SIM-902.json'],
        executionHistory: [],
      },
      {
        id: 'demo:sub:901:analyze-auth',
        name: '[DEMO] #SIM-901 · Module Analyst (auth)',
        shortName: 'analyze-auth (#SIM-901)',
        type: 'SUBAGENT',
        role: 'Module Analyst (auth)',
        deptId: 'task-room:SIM-901',
        deptName: 'Task #SIM-901 Room (SG)',
        color: '#818cf8',
        icon: '🔬',
        parentAgentId: 'demo:orchestrator:bot',
        childAgentIds: ['demo:sub:901:analyze-merge'],
        currentTask: 'SIM-901',
        status: phase === 0 ? 'PROCESSING' : 'COMPLETED',
        currentExecution: 'Tracing auth strategy & TOTP guard',
        ai: 'gemini:pro',
        slot: 'session-0',
        pid: 99101,
        tools: ['Read', 'Grep'],
        latestActivity: 'Đọc backend/src/auth/totp.guard.ts',
        durationSec: 28 + tick * 2,
        inputs: ['prompts/analyze-worker.md'],
        outputs: ['outputs/reports/SIM-901/orchestrator/analysis-auth.md'],
        executionHistory: [],
      },
      {
        id: 'demo:sub:901:analyze-checkout',
        name: '[DEMO] #SIM-901 · Module Analyst (checkout)',
        shortName: 'analyze-checkout (#SIM-901)',
        type: 'SUBAGENT',
        role: 'Module Analyst (checkout)',
        deptId: 'task-room:SIM-901',
        deptName: 'Task #SIM-901 Room (SG)',
        color: '#818cf8',
        icon: '🔬',
        parentAgentId: 'demo:orchestrator:bot',
        childAgentIds: ['demo:sub:901:analyze-merge'],
        currentTask: 'SIM-901',
        status: phase <= 1 ? 'WORKING' : 'COMPLETED',
        currentExecution: 'Tracing Stripe & Xendit checkout flow',
        ai: 'claude:opus',
        slot: 'session-1',
        pid: 99102,
        tools: ['Read', 'Grep', 'Glob'],
        latestActivity: 'Tìm "checkout.stripe.strategy" trong backend/src',
        durationSec: 34 + tick * 2,
        inputs: ['prompts/analyze-worker.md'],
        outputs: ['outputs/reports/SIM-901/orchestrator/analysis-checkout.md'],
        executionHistory: [],
      },
      {
        id: 'demo:sub:901:analyze-merge',
        name: '[DEMO] #SIM-901 · Analysis Synthesizer',
        shortName: 'analyze-merge (#SIM-901)',
        type: 'SUBAGENT',
        role: 'Analysis Synthesizer',
        deptId: 'task-room:SIM-901',
        deptName: 'Task #SIM-901 Room (SG)',
        color: '#c084fc',
        icon: '🧬',
        parentAgentId: 'demo:orchestrator:bot',
        childAgentIds: [],
        currentTask: 'SIM-901',
        status: phase <= 1 ? 'WAITING' : 'PROCESSING',
        currentExecution: 'Merging module analyses into analysis.md',
        ai: 'claude:opus',
        slot: phase <= 1 ? 'waiting upstream' : 'session-0',
        pid: phase <= 1 ? null : 99105,
        tools: ['Read', 'Write'],
        latestActivity: phase <= 1 ? 'Waiting for analyze-checkout to complete' : 'Ghi file outputs/reports/SIM-901/analysis.md',
        durationSec: 12 + tick,
        inputs: ['analysis-auth.md', 'analysis-checkout.md'],
        outputs: ['outputs/reports/SIM-901/analysis.md'],
        executionHistory: [],
      },
      {
        id: 'demo:sub:902:execute-sf',
        name: '[DEMO] #SIM-902 · Storefront Playwright Executor',
        shortName: 'execute-sf (#SIM-902)',
        type: 'SUBAGENT',
        role: 'Storefront Playwright Executor',
        deptId: 'task-room:SIM-902',
        deptName: 'Task #SIM-902 Room (PH)',
        color: '#34d399',
        icon: '🎭',
        parentAgentId: 'demo:orchestrator:bot',
        childAgentIds: [],
        currentTask: 'SIM-902',
        status: phase === 2 ? 'BLOCKED' : 'PROCESSING',
        currentExecution: 'Executing Storefront checkout cases 1..6 on PH staging',
        ai: 'claude:sonnet',
        slot: 'session-2,playwright-0',
        pid: 99201,
        tools: ['Bash(playwright-cli)', 'Write'],
        latestActivity: phase === 2 ? 'BLOCKED: Xendit 3DS sandbox timeout on case 4' : 'Chạy lệnh: playwright-cli -s=pacx-PH snapshot',
        durationSec: 64 + tick * 3,
        inputs: ['prompts/execute-sf.md', 'lanes.json'],
        outputs: ['outputs/reports/SIM-902/execution-playwright.md'],
        errorInfo: phase === 2 ? 'Xendit 3DS challenge frame timed out after 30s' : null,
        executionHistory: [],
      },
      {
        id: 'demo:bot:auth',
        name: '[DEMO] PACX Auth & Payment Bot (:3888)',
        shortName: 'pacx-auth-bot (Demo)',
        type: 'COMPANION_BOT',
        role: '2FA TOTP & Test Card Provider',
        deptId: 'companion-services',
        deptName: 'Companion Bot Hub (Demo)',
        color: '#10b981',
        icon: '🔐',
        parentAgentId: 'demo:orchestrator:bot',
        childAgentIds: [],
        currentTask: 'SIM-902',
        status: 'WORKING',
        currentExecution: 'Providing TOTP & Xendit 3DS OTP for #SIM-902',
        ai: 'TypeScript Daemon :3888',
        slot: 'port:3888',
        pid: 88388,
        tools: ['TOTP /api/2fa', 'Test Card Fill'],
        latestActivity: 'Issued TOTP for ST PH account',
        durationSec: 3600 + tick * 3,
        inputs: ['data/accounts.json'],
        outputs: ['reports/latest-matrix.json'],
        executionHistory: [],
      },
    ];

    var rooms = [
      {
        id: 'command-core',
        name: 'Command & Orchestration Core (Demo)',
        kind: 'COMMAND',
        color: '#3b82f6',
        center: [0, 0, 0],
        size: [6.4, 4.2],
        agentCount: 2,
        activeCount: 1,
        workstations: [
          { agentId: 'demo:human:hugo', roomId: 'command-core', roomName: 'Command Core', pos: [-1.4, 0, 0], rotY: 0, agent: demoAgents[0] },
          { agentId: 'demo:orchestrator:bot', roomId: 'command-core', roomName: 'Command Core', pos: [1.4, 0, 0], rotY: 0, agent: demoAgents[1] },
        ],
      },
      {
        id: 'task-room:SIM-901',
        name: 'Task #SIM-901 Room (SG)',
        kind: 'TASK',
        color: '#8b5cf6',
        center: [-7.5, 0, -4.5],
        size: [8.4, 4.4],
        agentCount: 3,
        activeCount: 2,
        workstations: [
          { agentId: 'demo:sub:901:analyze-auth', roomId: 'task-room:SIM-901', roomName: 'Task #SIM-901 Room', pos: [-10.0, 0, -4.5], rotY: 0.5, agent: demoAgents[2] },
          { agentId: 'demo:sub:901:analyze-checkout', roomId: 'task-room:SIM-901', roomName: 'Task #SIM-901 Room', pos: [-7.5, 0, -4.5], rotY: 0.5, agent: demoAgents[3] },
          { agentId: 'demo:sub:901:analyze-merge', roomId: 'task-room:SIM-901', roomName: 'Task #SIM-901 Room', pos: [-5.0, 0, -4.5], rotY: 0.5, agent: demoAgents[4] },
        ],
      },
      {
        id: 'task-room:SIM-902',
        name: 'Task #SIM-902 Room (PH)',
        kind: 'TASK',
        color: '#34d399',
        center: [7.5, 0, -4.5],
        size: [5.2, 4.2],
        agentCount: 1,
        activeCount: 1,
        workstations: [
          { agentId: 'demo:sub:902:execute-sf', roomId: 'task-room:SIM-902', roomName: 'Task #SIM-902 Room', pos: [7.5, 0, -4.5], rotY: -0.5, agent: demoAgents[5] },
        ],
      },
      {
        id: 'companion-services',
        name: 'Companion Bot Hub (Demo)',
        kind: 'COMPANION',
        color: '#10b981',
        center: [0, 0, 6.2],
        size: [5.2, 4.0],
        agentCount: 1,
        activeCount: 1,
        workstations: [
          { agentId: 'demo:bot:auth', roomId: 'companion-services', roomName: 'Companion Bot Hub', pos: [0, 0, 6.2], rotY: Math.PI, agent: demoAgents[6] },
        ],
      },
    ];

    var workstations = rooms.flatMap(function (r) { return r.workstations; });
    var conns = [
      {
        id: 'demo:conn:1',
        workflowId: 'demo:wf:901',
        taskId: 'SIM-901',
        sourceAgentId: 'demo:orchestrator:bot',
        sourceName: 'Orchestrator (Demo)',
        targetAgentId: 'demo:sub:901:analyze-auth',
        targetName: 'analyze-auth (#SIM-901)',
        delegatedTask: 'Analyze auth module (#SIM-901)',
        delegationTime: new Date().toISOString(),
        status: 'ACTIVE',
        returnedResult: 'In progress (gemini:pro)',
        fromPos: [1.4, 0, 0],
        toPos: [-10.0, 0, -4.5],
        color: '#38bdf8',
        active: true,
      },
      {
        id: 'demo:conn:2',
        workflowId: 'demo:wf:901',
        taskId: 'SIM-901',
        sourceAgentId: 'demo:orchestrator:bot',
        sourceName: 'Orchestrator (Demo)',
        targetAgentId: 'demo:sub:901:analyze-checkout',
        targetName: 'analyze-checkout (#SIM-901)',
        delegatedTask: 'Analyze checkout module (#SIM-901)',
        delegationTime: new Date().toISOString(),
        status: 'ACTIVE',
        returnedResult: 'In progress (claude:opus)',
        fromPos: [1.4, 0, 0],
        toPos: [-7.5, 0, -4.5],
        color: '#38bdf8',
        active: true,
      },
      {
        id: 'demo:conn:3',
        workflowId: 'demo:wf:901',
        taskId: 'SIM-901',
        sourceAgentId: 'demo:sub:901:analyze-auth',
        sourceName: 'analyze-auth (#SIM-901)',
        targetAgentId: 'demo:sub:901:analyze-merge',
        targetName: 'analyze-merge (#SIM-901)',
        delegatedTask: 'Handover analysis-auth.md -> analyze-merge',
        delegationTime: new Date().toISOString(),
        status: phase >= 2 ? 'ACTIVE' : 'WAITING',
        returnedResult: 'analysis-auth.md ready',
        fromPos: [-10.0, 0, -4.5],
        toPos: [-5.0, 0, -4.5],
        color: phase >= 2 ? '#10b981' : '#f59e0b',
        active: true,
      },
      {
        id: 'demo:conn:4',
        workflowId: 'demo:wf:902',
        taskId: 'SIM-902',
        sourceAgentId: 'demo:bot:auth',
        sourceName: 'pacx-auth-bot (Demo)',
        targetAgentId: 'demo:sub:902:execute-sf',
        targetName: 'execute-sf (#SIM-902)',
        delegatedTask: '2FA TOTP & Xendit Test Card Injection (#SIM-902)',
        delegationTime: new Date().toISOString(),
        status: 'ACTIVE',
        returnedResult: 'OTP 849201 injected',
        fromPos: [0, 0, 6.2],
        toPos: [7.5, 0, -4.5],
        color: '#10b981',
        active: true,
      },
    ];

    var demoWorkflows = [
      {
        workflowId: 'demo:wf:901',
        name: '[DEMO] Task #SIM-901 Parallel Source Analysis (SG)',
        taskId: 'SIM-901',
        owner: 'demo:orchestrator:bot',
        currentStage: 'Source Analysis (Fan-Out / Fan-In)',
        rawStage: 'analyze',
        percent: 38,
        etaSec: 420,
        activeAgents: ['demo:sub:901:analyze-auth', 'demo:sub:901:analyze-checkout'],
        waitingAgents: ['demo:sub:901:analyze-merge'],
        completedTasks: ['plan'],
        failedTasks: [],
        blockedDependencies: [],
        durationSec: 45 + tick * 3,
        startedAt: new Date(Date.now() - 60000).toISOString(),
        endedAt: null,
        edges: conns.slice(0, 3),
      },
      {
        workflowId: 'demo:wf:902',
        name: '[DEMO] Task #SIM-902 Hybrid Storefront Execution (PH)',
        taskId: 'SIM-902',
        owner: 'demo:orchestrator:bot',
        currentStage: 'Staging Execution (Playwright Lane)',
        rawStage: 'execute',
        percent: 72,
        etaSec: 180,
        activeAgents: ['demo:sub:902:execute-sf', 'demo:bot:auth'],
        waitingAgents: [],
        completedTasks: ['plan', 'analyze', 'cases', 'review-cases', 'sheet', 'gate2', 'signin'],
        failedTasks: [],
        blockedDependencies: phase === 2 ? ['Xendit 3DS challenge frame timeout'] : [],
        durationSec: 120 + tick * 3,
        startedAt: new Date(Date.now() - 180000).toISOString(),
        endedAt: null,
        edges: [conns[3]],
      },
    ];

    var nowIso = new Date().toISOString();
    var demoEvents = [
      {
        eventId: 'demo-ev-1-' + tick,
        projectId: 'demo-sandbox',
        agentId: 'demo:sub:901:analyze-auth',
        parentAgentId: 'demo:orchestrator:bot',
        taskId: 'SIM-901',
        workflowId: 'demo:wf:901',
        eventType: 'tool_started',
        status: 'processing',
        timestamp: nowIso,
        source: 'demo-simulator',
        message: '[DEMO] analyze-auth invoked Read(backend/src/auth/totp.guard.ts)',
        metadata: {},
      },
      {
        eventId: 'demo-ev-2-' + tick,
        projectId: 'demo-sandbox',
        agentId: 'demo:bot:auth',
        parentAgentId: 'demo:orchestrator:bot',
        taskId: 'SIM-902',
        workflowId: 'demo:wf:902',
        eventType: 'task_started',
        status: 'working',
        timestamp: nowIso,
        source: 'demo-simulator',
        message: '[DEMO] pacx-auth-bot supplied 2FA TOTP & Xendit test card to execute-sf (#SIM-902)',
        metadata: {},
      },
    ];

    return {
      mode: 'DEMO',
      agentRegistry: {
        activeAgents: demoAgents,
        archivedAgents: [],
        counts: {
          totalDiscovered: demoAgents.length,
          activeInOffice: demoAgents.length,
          working: demoAgents.filter(function (a) { return a.status === 'WORKING'; }).length,
          processing: demoAgents.filter(function (a) { return a.status === 'PROCESSING'; }).length,
          delegating: demoAgents.filter(function (a) { return a.status === 'DELEGATING'; }).length,
          waiting: demoAgents.filter(function (a) { return a.status === 'WAITING'; }).length,
          idle: demoAgents.filter(function (a) { return a.status === 'IDLE'; }).length,
          completed: demoAgents.filter(function (a) { return a.status === 'COMPLETED'; }).length,
          failed: demoAgents.filter(function (a) { return a.status === 'FAILED'; }).length,
          blocked: demoAgents.filter(function (a) { return a.status === 'BLOCKED'; }).length,
          paused: 0,
          disconnected: 0,
          unknown: 0,
        },
      },
      workflows: demoWorkflows,
      officeLayout: {
        generatedAt: nowIso,
        rooms: rooms,
        workstations: workstations,
        connections: conns,
      },
      events: demoEvents,
      telemetryAudit: livePayload ? livePayload.telemetryAudit : null,
    };
  }

  function getActivePayload() {
    if (appMode === 'DEMO') return buildIsolatedDemoPayload(demoTick);
    return livePayload;
  }

  // ---------- UI RENDERING: Mode Banner, Dynamic KPIs, Inspector, Workflows, Timeline ----------

  function renderTopModeBanner(payload) {
    var modeBadge = document.getElementById('modeIndicatorBadge');
    var btnDemo = document.getElementById('btnDemo');
    if (modeBadge) {
      if (appMode === 'DEMO') {
        modeBadge.className = 'pill warn';
        modeBadge.textContent = '🟠 DEMO';
      } else {
        modeBadge.className = 'pill ok';
        modeBadge.textContent = '🟢 LIVE';
      }
    }
    if (btnDemo) {
      btnDemo.classList.toggle('demo-on', appMode === 'DEMO');
      btnDemo.textContent = appMode === 'DEMO' ? '🟢 Về LIVE' : '🎬 Demo';
    }
    var selProfile = document.getElementById('selAiProfile');
    if (selProfile && payload) {
      var activeProf = (payload.aiConfig && payload.aiConfig.profile) || payload.profile || 'claude';
      if (selProfile.value !== activeProf) selProfile.value = activeProf;
    }
    var summaryPill = document.getElementById('officeSummaryPill');
    if (summaryPill && payload && payload.agentRegistry) {
      var c = payload.agentRegistry.counts;
      var activeNow = (c.working || 0) + (c.processing || 0) + (c.delegating || 0);
      var activeLay = resolveActiveLayout(payload);
      summaryPill.textContent =
        (activeLay ? activeLay.rooms.length : 0) + ' Phòng · ' +
        c.activeInOffice + ' Bàn · ' +
        activeNow + ' Chạy · ' +
        (c.waiting || 0) + ' Chờ';
      summaryPill.className = 'pill ' + (c.failed || c.blocked ? 'bad' : activeNow > 0 ? 'run' : 'ok');

      var courierText = document.getElementById('courierText');
      if (courierText) {
        var conns = (activeLay && activeLay.connections) || [];
        var activeConn = conns.find(function (cn) { return cn.active; }) || conns[0];
        if (activeConn) {
          courierText.textContent = activeConn.sourceName + ' → ' + activeConn.targetName + ' · ' + activeConn.delegatedTask;
        } else {
          courierText.textContent = c.totalDiscovered + ' agents · ' + (activeLay ? activeLay.rooms.length : 0) + ' phòng (' + topologyMode.toUpperCase() + ')';
        }
      }
    }
  }

  function renderOperationsDashboard(payload) {
    if (!payload || !payload.agentRegistry) return;
    var c = payload.agentRegistry.counts;
    var wfs = payload.workflows || [];
    var activeWf = wfs.filter(function (w) { return w.activeAgents.length > 0 || w.waitingAgents.length > 0; }).length;
    var completedTasks = wfs.reduce(function (s, w) { return s + (w.completedTasks ? w.completedTasks.length : 0); }, 0);
    var blockedTasks = wfs.filter(function (w) { return w.blockedDependencies && w.blockedDependencies.length > 0; }).length;

    var kpisEl = document.getElementById('kpis');
    if (kpisEl) {
      var items = [
        ['Agents', c.totalDiscovered],
        ['Working', (c.working || 0) + (c.delegating || 0)],
        ['Tools', c.processing || 0],
        ['Waiting', c.waiting || 0],
        ['Idle', c.idle || 0],
        ['Failed/Disc', (c.failed || 0) + (c.disconnected || 0)],
        ['Workflows', activeWf + '/' + wfs.length],
        ['Done/Block', completedTasks + '/' + blockedTasks],
      ];
      kpisEl.innerHTML = items.map(function (it) {
        return '<div class="kpi"><span class="mute">' + esc(it[0]) + '</span><b>' + esc(it[1]) + '</b></div>';
      }).join('');
    }
  }

  function renderWorkflowRibbon(payload) {
    var ribbon = document.getElementById('pipelineRibbon');
    if (!ribbon || !payload) return;
    var wfs = payload.workflows || [];
    if (!wfs.length) {
      ribbon.innerHTML = '<div class="pipe-step">No workflows discovered yet</div>';
      return;
    }
    ribbon.innerHTML = wfs.map(function (wf) {
      var isSelected = selection.kind === 'WORKFLOW' && selection.id === wf.workflowId;
      var hasFail = (wf.failedTasks && wf.failedTasks.length > 0);
      var hasBlock = (wf.blockedDependencies && wf.blockedDependencies.length > 0);
      var isActive = (wf.activeAgents && wf.activeAgents.length > 0);
      var badgeCls = hasFail ? 'sc-blocked' : isActive ? 'sc-running' : hasBlock ? 'sc-waiting' : '';
      return '<div class="pipe-step' + (isSelected ? ' current' : '') + '" onclick="window.__selectWorkflow(\'' + esc(wf.workflowId) + '\')">' +
        '<span class="pipe-step-num">' + esc(wf.percent != null ? wf.percent + '%' : '•') + '</span>' +
        '<span><b>' + esc(wf.name) + '</b></span>' +
        '<span class="step-chip ' + badgeCls + '">' + esc(wf.currentStage) + '</span>' +
      '</div>';
    }).join('');
  }

  function renderInspector(payload) {
    var ins = document.getElementById('roleInspector');
    if (!ins || !payload) return;

    var activeAgents = payload.agentRegistry.activeAgents || [];
    var archivedAgents = payload.agentRegistry.archivedAgents || [];
    var allAgents = activeAgents.concat(archivedAgents);
    var conns = (payload.officeLayout && payload.officeLayout.connections) || [];
    var wfs = payload.workflows || [];

    if (selection.kind === 'CONNECTION') {
      var conn = conns.find(function (c) { return c.id === selection.id; }) || conns[0];
      if (conn) {
        ins.innerHTML =
          '<div class="inspector-box" style="border-color:' + esc(conn.color || '#38bdf8') + '">' +
            '<h3><span>🔗 ' + esc(conn.sourceName) + ' &rarr; ' + esc(conn.targetName) + '</span><span class="cl-badge b-WORKING" style="display:inline-block">' + esc(conn.status) + '</span></h3>' +
            '<div class="ins-job">' +
              '<div><b>Task:</b> ' + esc(conn.delegatedTask) + '</div>' +
              '<div style="margin-top:3px"><a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(conn.sourceAgentId) + '\')" style="color:#38bdf8">' + esc(conn.sourceName) + '</a> &rarr; <a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(conn.targetAgentId) + '\')" style="color:#34d399">' + esc(conn.targetName) + '</a></div>' +
              (conn.workflowId ? '<div style="margin-top:3px"><a href="javascript:void(0)" onclick="window.__selectWorkflow(\'' + esc(conn.workflowId) + '\')" style="color:#c084fc">Xem Workflow &rarr;</a></div>' : '') +
            '</div>' +
          '</div>';
        return;
      }
    }

    if (selection.kind === 'WORKFLOW') {
      var wf = wfs.find(function (w) { return w.workflowId === selection.id; }) || wfs[0];
      if (wf) {
        var wfTaskId = wf.taskId ? String(wf.taskId).replace(/^#/, '') : null;
        var canAbortWf = appMode === 'LIVE' && payload.canAct && wfTaskId && !/^(CLOSED|DONE)$/.test(wf.currentStage);
        var canDeleteWf = appMode === 'LIVE' && payload.canAct && wfTaskId;
        ins.innerHTML =
          '<div class="inspector-box" style="border-color:#8b5cf6">' +
            '<h3><span>🔄 ' + esc(wf.name) + '</span><span class="cl-badge b-WORKING" style="display:inline-block">' + esc(wf.currentStage) + '</span></h3>' +
            '<div class="ins-job">' +
              '<div><b>Tiến độ:</b> ' + esc(wf.percent ?? 0) + '% &middot; <b>Thời lượng:</b> ' + dur(wf.durationSec) + '</div>' +
              '<div style="margin-top:3px"><b>Đang chạy:</b> ' + ((wf.activeAgents || []).map(function (id) { return '<a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(id) + '\')" style="color:#38bdf8;margin-right:4px">' + esc(id) + '</a>'; }).join('') || '0') + ' &middot; <b>Chờ:</b> ' + (wf.waitingAgents || []).length + '</div>' +
              '<div style="margin-top:6px;display:flex;gap:5px;flex-wrap:wrap">' +
                (canAbortWf ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'abort', id: wfTaskId })) + '\' data-confirm="Đóng ngang task #' + esc(wfTaskId) + ' (dừng mọi sub-agent và đánh dấu CLOSED)?">✕ Đóng ngang #' + esc(wfTaskId) + '</button>' : '') +
                (canDeleteWf ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'delete', id: wfTaskId })) + '\' data-confirm="Xóa hoàn toàn file trạng thái state/' + esc(wfTaskId) + '.json, logs/' + esc(wfTaskId) + ' và gates của task #' + esc(wfTaskId) + ' khỏi máy?">🗑️ Xóa file #' + esc(wfTaskId) + '</button>' : '') +
              '</div>' +
            '</div>' +
          '</div>';
        return;
      }
    }

    // Default: Compact Agent Inspector
    var agent = allAgents.find(function (a) { return a.id === selection.id; }) || activeAgents[0];
    if (!agent) {
      ins.innerHTML = '<div class="inspector-box">Chưa chọn Agent</div>';
      return;
    }
    var stMeta = STATE_META[agent.status] || STATE_META.UNKNOWN;
    var parentLink = agent.parentAgentId
      ? '<a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(agent.parentAgentId) + '\')" style="color:#38bdf8">' + esc(agent.parentAgentId) + '</a>'
      : 'Root';
    var childrenLinks = (agent.childAgentIds && agent.childAgentIds.length)
      ? agent.childAgentIds.slice(0, 8).map(function (cid) {
          return '<a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(cid) + '\')" style="color:#34d399;margin-right:5px">' + esc(cid) + '</a>';
        }).join('')
      : '0';
    var cleanTaskId = agent.currentTask ? String(agent.currentTask).split(/[\s,]+/)[0].replace(/^#/, '') : null;
    var wfId = cleanTaskId ? 'wf:task:' + cleanTaskId : null;
    var wfExists = wfId && wfs.some(function (w) { return w.workflowId === wfId; });
    var canAbortAgentTask = appMode === 'LIVE' && payload.canAct && cleanTaskId && /^[0-9A-Za-z_-]+$/.test(cleanTaskId);
    var canEditKindAi = appMode === 'LIVE' && payload.canAct && agent.aiKind;
    var curLocalSpec = canEditKindAi && payload.aiConfig && payload.aiConfig.localAssign ? payload.aiConfig.localAssign[agent.aiKind] : '';
    var curSpecStr = Array.isArray(curLocalSpec) ? curLocalSpec[0] : String(curLocalSpec || '');
    var aiSelectHtml = canEditKindAi
      ? '<div style="margin-top:5px;display:flex;align-items:center;gap:5px"><span>🤖 Model:</span>' +
          '<select class="btn-3d" style="flex:1;padding:2px 6px" onchange="window.changeKindAi(\'' + esc(agent.aiKind) + '\', this.value)">' +
            '<option value=""' + (curSpecStr === '' ? ' selected' : '') + '>Theo Profile (' + esc(payload.profile || 'claude') + ')</option>' +
            '<option value="claude:opus"' + (curSpecStr === 'claude:opus' ? ' selected' : '') + '>claude:opus (Opus 4.6)</option>' +
            '<option value="claude:sonnet"' + (curSpecStr === 'claude:sonnet' ? ' selected' : '') + '>claude:sonnet (Sonnet 4.6)</option>' +
            '<option value="claude:haiku"' + (curSpecStr === 'claude:haiku' ? ' selected' : '') + '>claude:haiku (Haiku 4.5)</option>' +
            '<option value="gemini:pro"' + (curSpecStr === 'gemini:pro' ? ' selected' : '') + '>gemini:pro (Gemini 2.5 Pro)</option>' +
            '<option value="gemini:flash"' + (curSpecStr === 'gemini:flash' ? ' selected' : '') + '>gemini:flash (Gemini 2.5 Flash)</option>' +
          '</select>' +
        '</div>'
      : '';

    ins.innerHTML =
      '<div class="inspector-box" style="border-color:' + esc(agent.color || stMeta.css) + '88">' +
        '<h3><span>' + esc(agent.icon || '🤖') + ' ' + esc(agent.shortName || agent.name) + '</span><span class="cl-badge ' + stMeta.badge + '" style="display:inline-block">' + esc(stMeta.label) + '</span></h3>' +
        '<div class="ins-desc">' + esc(agent.role) + '</div>' +
        '<div class="ins-job">' +
          '<div style="color:#38bdf8;font-weight:600">' + esc(agent.latestActivity || agent.currentExecution || '-') + '</div>' +
          '<div style="margin-top:3px;color:#94a3b8">Task: <code>' + esc(agent.currentTask || '-') + '</code>' +
            (wfExists ? ' <a href="javascript:void(0)" onclick="window.__selectWorkflow(\'' + esc(wfId) + '\')" style="color:#c084fc">&rarr; WF</a>' : '') +
            ' &middot; AI: <code>' + esc(agent.ai || '-') + '</code> &middot; ' + dur(agent.durationSec) +
          '</div>' +
          aiSelectHtml +
          (agent.errorInfo ? '<div style="margin-top:4px;padding:3px 6px;background:#3b1512;border:1px solid #ef4444;border-radius:4px;color:#fca5a5">' + esc(agent.errorInfo) + '</div>' : '') +
          '<div style="margin-top:5px;display:flex;gap:5px;flex-wrap:wrap">' +
            '<button class="fbtn" onclick="window.__selectAgent(\'' + esc(agent.id) + '\', true);if(window.__office3D)window.__office3D.focusAgent(\'' + esc(agent.id) + '\', true)">🔍 Zoom sát bàn 3D</button>' +
            (canAbortAgentTask ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'abort', id: cleanTaskId })) + '\' data-confirm="Đóng ngang task #' + esc(cleanTaskId) + ' (dừng mọi sub-agent và đánh dấu CLOSED)?">✕ Đóng ngang #' + esc(cleanTaskId) + '</button>' : '') +
            (canAbortAgentTask ? '<button class="fbtn danger" data-act=\'' + esc(JSON.stringify({ action: 'delete', id: cleanTaskId })) + '\' data-confirm="Xóa hoàn toàn file trạng thái state/' + esc(cleanTaskId) + '.json, logs/' + esc(cleanTaskId) + ' và gates của task #' + esc(cleanTaskId) + ' khỏi máy?">🗑️ Xóa file #' + esc(cleanTaskId) + '</button>' : '') +
          '</div>' +
          '<details style="margin-top:4px;color:#94a3b8;font-size:10px"><summary style="cursor:pointer">Chi tiết kỹ thuật &amp; phân cấp</summary>' +
            '<div style="margin-top:3px">ID: <code>' + esc(agent.id) + '</code> &middot; Phòng: ' + esc(agent.deptName || agent.deptId) + '</div>' +
            '<div>Cha: ' + parentLink + ' &middot; Con: ' + childrenLinks + '</div>' +
            '<div>Tools: <code>' + esc((agent.tools || []).join(', ') || '-') + '</code></div>' +
          '</details>' +
        '</div>' +
      '</div>';
  }

  function renderRosterAndConnections(payload) {
    var roster = document.getElementById('roleRoster');
    if (!roster || !payload || !payload.agentRegistry) return;

    var activeAgents = payload.agentRegistry.activeAgents || [];
    var archivedAgents = payload.agentRegistry.archivedAgents || [];
    var conns = (payload.officeLayout && payload.officeLayout.connections) || [];

    // Sort active agents: working/processing/delegating/waiting/blocked first, then persistent leaders/bots, then templates
    var stateOrder = { PROCESSING: 0, WORKING: 1, DELEGATING: 2, BLOCKED: 3, FAILED: 4, DISCONNECTED: 5, WAITING: 6, COMPLETED: 7, PAUSED: 8, IDLE: 9, UNKNOWN: 10 };
    var sorted = activeAgents.slice().sort(function (a, b) {
      var sa = stateOrder[a.status] ?? 9;
      var sb = stateOrder[b.status] ?? 9;
      if (sa !== sb) return sa - sb;
      if (a.type !== b.type) {
        if (a.type === 'SUBAGENT') return -1;
        if (b.type === 'SUBAGENT') return 1;
      }
      return String(a.id).localeCompare(String(b.id));
    });

    var agentsHtml = sorted.map(function (a) {
      var stMeta = STATE_META[a.status] || STATE_META.UNKNOWN;
      var isSel = selection.kind === 'AGENT' && selection.id === a.id;
      return '<div class="role-row' + (isSel ? ' selected' : '') + '" onclick="window.__selectAgent(\'' + esc(a.id) + '\')">' +
        '<div class="role-row-left">' +
          '<div class="role-icon" style="background:' + esc(a.color || '#3b82f6') + '22;border:1px solid ' + esc(a.color || '#3b82f6') + '66">' + esc(a.icon || '🤖') + '</div>' +
          '<div class="role-info">' +
            '<div class="role-name">' + esc(a.shortName || a.name) + '</div>' +
            '<div class="role-sub">' + esc(a.latestActivity || a.currentExecution || a.role) + '</div>' +
          '</div>' +
        '</div>' +
        '<span class="cl-badge ' + stMeta.badge + '">' + esc(stMeta.label) + '</span>' +
      '</div>';
    }).join('');

    var connHtml = conns.length
      ? '<div style="margin-top:10px;font-weight:700;font-size:11px;color:#94a3b8;text-transform:uppercase">Live Task Connections (' + conns.length + ')</div>' +
        conns.slice(0, 12).map(function (c) {
          var isSel = selection.kind === 'CONNECTION' && selection.id === c.id;
          return '<div class="role-row' + (isSel ? ' selected' : '') + '" onclick="window.__selectConnection(\'' + esc(c.id) + '\')">' +
            '<div class="role-row-left">' +
              '<div class="role-icon" style="background:#0284c722;border:1px solid #38bdf866">🔗</div>' +
              '<div class="role-info">' +
                '<div class="role-name">' + esc(c.sourceName) + ' &rarr; ' + esc(c.targetName) + '</div>' +
                '<div class="role-sub">' + esc(c.delegatedTask) + '</div>' +
              '</div>' +
            '</div>' +
            '<span class="cl-badge ' + (c.status === 'ACTIVE' ? 'b-WORKING' : c.status === 'WAITING' ? 'b-QUEUED' : 'b-IDLE') + '">' + esc(c.status) + '</span>' +
          '</div>';
        }).join('')
      : '';

    var archHtml = archivedAgents.length
      ? '<details style="margin-top:10px"><summary style="font-weight:700;font-size:11px;color:#94a3b8;cursor:pointer">Archived / Completed History (' + archivedAgents.length + ')</summary><div style="display:grid;gap:5px;margin-top:6px">' +
        archivedAgents.slice(-15).reverse().map(function (a) {
          return '<div class="role-row" onclick="window.__selectAgent(\'' + esc(a.id) + '\')">' +
            '<div class="role-info"><div class="role-name">' + esc(a.name) + '</div><div class="role-sub">' + esc(a.latestActivity || a.currentExecution || '-') + '</div></div>' +
            '<span class="cl-badge b-COMPLETED">ARCHIVED</span>' +
          '</div>';
        }).join('') +
        '</div></details>'
      : '';

    roster.innerHTML = agentsHtml + connHtml + archHtml;
  }

  function renderTimelineAndTelemetry(payload) {
    if (!payload) return;
    var tlWrap = document.getElementById('activityTimeline');
    var auditWrap = document.getElementById('telemetryAuditPanel');

    // Update filter dropdown options dynamically without resetting current selections
    var prjSel = document.getElementById('fltProject');
    if (prjSel) {
      var curPrj = filters.projectId || 'ALL';
      var prjSet = {};
      (payload.events || []).forEach(function (ev) { if (ev.projectId) prjSet[ev.projectId] = true; });
      var prjOpts = ['<option value="ALL">All Projects</option>'].concat(
        Object.keys(prjSet).sort().map(function (p) {
          return '<option value="' + esc(p) + '"' + (p === curPrj ? ' selected' : '') + '>' + esc(p) + '</option>';
        })
      );
      if (prjSel.innerHTML !== prjOpts.join('')) prjSel.innerHTML = prjOpts.join('');
    }

    var wfSel = document.getElementById('fltWorkflow');
    if (wfSel) {
      var curWf = filters.workflowId || 'ALL';
      var wfOpts = ['<option value="ALL">All Workflows</option>'].concat(
        (payload.workflows || []).map(function (w) {
          return '<option value="' + esc(w.workflowId) + '"' + (w.workflowId === curWf ? ' selected' : '') + '>' + esc(w.name) + '</option>';
        })
      );
      if (wfSel.innerHTML !== wfOpts.join('')) wfSel.innerHTML = wfOpts.join('');
    }

    var agSel = document.getElementById('fltAgent');
    if (agSel && payload.agentRegistry) {
      var curAg = filters.agentId || 'ALL';
      var agOpts = ['<option value="ALL">All Agents</option>'].concat(
        (payload.agentRegistry.activeAgents || []).map(function (a) {
          return '<option value="' + esc(a.id) + '"' + (a.id === curAg ? ' selected' : '') + '>' + esc(a.shortName || a.name) + '</option>';
        })
      );
      if (agSel.innerHTML !== agOpts.join('')) agSel.innerHTML = agOpts.join('');
    }

    var stSel = document.getElementById('fltStatus');
    if (stSel) {
      var curSt = filters.status || 'ALL';
      var stOpts = ['<option value="ALL">All Statuses</option>'].concat(
        Object.keys(STATE_META).map(function (st) {
          return '<option value="' + esc(st) + '"' + (st === curSt ? ' selected' : '') + '>' + esc(st) + '</option>';
        })
      );
      if (stSel.innerHTML !== stOpts.join('')) stSel.innerHTML = stOpts.join('');
    }

    if (tlWrap) {
      var evs = (payload.events || []).filter(function (e) {
        if (filters.projectId && filters.projectId !== 'ALL' && e.projectId !== filters.projectId) return false;
        if (filters.workflowId && filters.workflowId !== 'ALL' && e.workflowId !== filters.workflowId) return false;
        if (filters.agentId && filters.agentId !== 'ALL' && e.agentId !== filters.agentId && e.parentAgentId !== filters.agentId) return false;
        if (filters.taskId && filters.taskId !== 'ALL' && String(e.taskId) !== String(filters.taskId)) return false;
        if (filters.status && filters.status !== 'ALL' && String(e.status).toUpperCase() !== filters.status) return false;
        if (filters.q) {
          var q = filters.q.toLowerCase();
          var hay = (e.message + ' ' + e.agentId + ' ' + (e.taskId || '') + ' ' + e.eventType).toLowerCase();
          if (hay.indexOf(q) === -1) return false;
        }
        return true;
      });

      if (!evs.length) {
        tlWrap.innerHTML = '<div class="empty">No matching events for current filters.</div>';
      } else {
        tlWrap.innerHTML = '<table><tr><th>Timestamp</th><th>Event Type</th><th>Agent</th><th>Task / Workflow</th><th>Status</th><th>Source</th><th>Execution Activity</th></tr>' +
          evs.slice(0, 45).map(function (e) {
            var stUp = String(e.status || '').toUpperCase();
            var pillCls = stUp === 'COMPLETED' ? 'ok' : stUp === 'FAILED' || stUp === 'BLOCKED' ? 'bad' : stUp === 'WAITING' ? 'warn' : 'run';
            return '<tr>' +
              '<td class="mute" style="white-space:nowrap">' + esc(fmtTime(e.timestamp)) + '</td>' +
              '<td><code>' + esc(e.eventType) + '</code></td>' +
              '<td><a href="javascript:void(0)" onclick="window.__selectAgent(\'' + esc(e.agentId) + '\')"><b>' + esc(e.agentId) + '</b></a></td>' +
              '<td>' + (e.taskId ? '<code>#' + esc(e.taskId) + '</code> ' : '') + (e.workflowId ? '<span class="mute">' + esc(e.workflowId) + '</span>' : '-') + '</td>' +
              '<td><span class="pill ' + pillCls + '">' + esc(stUp) + '</span></td>' +
              '<td class="mute">' + esc(e.source) + '</td>' +
              '<td>' + esc(e.message) + '</td>' +
            '</tr>';
          }).join('') + '</table>';
      }
    }

    if (auditWrap && payload.telemetryAudit) {
      var ta = payload.telemetryAudit;
      auditWrap.innerHTML =
        '<table><tr><th>Adapter / Source</th><th>Path</th><th>Status</th><th>Coverage</th><th>Detail &amp; Missing Instrumentation Notes</th></tr>' +
        (ta.sources || []).map(function (s) {
          var cls = s.coverage === 'FULL' ? 'ok' : s.coverage === 'PARTIAL' ? 'warn' : 'bad';
          return '<tr>' +
            '<td><b>' + esc(s.name) + '</b></td>' +
            '<td><code>' + esc(s.path) + '</code></td>' +
            '<td><span class="pill ' + cls + '">' + esc(s.status) + '</span></td>' +
            '<td><span class="pill ' + cls + '">' + esc(s.coverage) + '</span></td>' +
            '<td>' + esc(s.detail) + (s.missingReason ? '<div style="color:var(--warn);font-size:11.5px;margin-top:2px">⚠️ ' + esc(s.missingReason) + '</div>' : '') + '</td>' +
          '</tr>';
        }).join('') + '</table>';
    }
  }

  // ---------- THREE.JS DYNAMIC 3D ISOMETRIC SCENE ----------
  function initDynamic3DScene() {
    var canvas = document.getElementById('officeCanvas');
    var wrap = document.getElementById('stageWrap');
    if (!canvas || !wrap) return;

    if (!window.THREE) {
      // 2D Canvas fallback when offline / CDN blocked
      var ctx = canvas.getContext('2d');
      function draw2DFallback() {
        canvas.width = wrap.clientWidth || 800;
        canvas.height = wrap.clientHeight || 560;
        ctx.fillStyle = '#090d18';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        var p = getActivePayload();
        var wss = (p && p.officeLayout && p.officeLayout.workstations) || [];
        var cx = canvas.width * 0.5, cy = canvas.height * 0.5;
        wss.forEach(function (w) {
          var sx = cx + w.pos[0] * 28, sy = cy + w.pos[2] * 24;
          var stMeta = STATE_META[w.agent.status] || STATE_META.IDLE;
          ctx.fillStyle = stMeta.css;
          ctx.beginPath();
          ctx.arc(sx, sy, 14, 0, Math.PI * 2);
          ctx.fill();
          var lbl = document.getElementById('lbl-' + w.agentId);
          if (lbl) { lbl.style.display = 'block'; lbl.style.left = sx + 'px'; lbl.style.top = (sy - 18) + 'px'; }
        });
        requestAnimationFrame(draw2DFallback);
      }
      requestAnimationFrame(draw2DFallback);
      return;
    }

    var THREE = window.THREE;
    var renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2.0));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    var scene = new THREE.Scene();
    scene.background = new THREE.Color(0x060a12);
    scene.fog = new THREE.FogExp2(0x060a12, 0.013);

    var camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
    var camState = {
      theta: 0.62,
      phi: 0.84,
      radius: 24.5,
      target: new THREE.Vector3(0, 0.85, 0),
      goalTheta: 0.62,
      goalPhi: 0.84,
      goalRadius: 24.5,
      goalTarget: new THREE.Vector3(0, 0.85, 0),
    };

    // Multi-point studio + cyber-office lighting so every side of every model is crisp and readable
    scene.add(new THREE.HemisphereLight(0xbae6fd, 0x0f172a, 0.95));
    var dirLight = new THREE.DirectionalLight(0xf8fafc, 1.05);
    dirLight.position.set(15, 26, 18);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 2048;
    dirLight.shadow.mapSize.height = 2048;
    dirLight.shadow.bias = -0.0005;
    var sd = 22;
    dirLight.shadow.camera.left = -sd; dirLight.shadow.camera.right = sd;
    dirLight.shadow.camera.top = sd; dirLight.shadow.camera.bottom = -sd;
    scene.add(dirLight);

    var rimLight = new THREE.DirectionalLight(0x38bdf8, 0.42);
    rimLight.position.set(-16, 14, -14);
    scene.add(rimLight);

    // Procedural Dark Parquet / Slate Flooring Texture
    function createProceduralParquetTexture() {
      var c = document.createElement('canvas');
      c.width = 512; c.height = 512;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#0a0f1d';
      ctx.fillRect(0, 0, 512, 512);
      var tileW = 64, tileH = 32;
      for (var y = 0; y < 512; y += tileH) {
        var rowIdx = Math.floor(y / tileH);
        var shift = (rowIdx % 2) * (tileW / 2);
        for (var x = -tileW; x < 512 + tileW; x += tileW) {
          var px = x + shift;
          var v = ((px * 13 + y * 17) % 7) - 3;
          var r = 16 + v, g = 24 + v * 2, b = 40 + v * 3;
          ctx.fillStyle = 'rgb(' + r + ',' + g + ',' + b + ')';
          ctx.fillRect(px + 1, y + 1, tileW - 2, tileH - 2);
          // Highlight & shadow for bevel
          ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
          ctx.fillRect(px + 1, y + 1, tileW - 2, 1);
          ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
          ctx.fillRect(px + 1, y + tileH - 2, tileW - 2, 1);
        }
      }
      // Glowing tech circuit inlays along seams
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.lineWidth = 1;
      for (var i = 64; i < 512; i += 128) {
        ctx.beginPath();
        ctx.moveTo(0, i); ctx.lineTo(512, i);
        ctx.moveTo(i, 0); ctx.lineTo(i, 512);
        ctx.stroke();
      }
      var tex = new THREE.CanvasTexture(c);
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(12, 12);
      return tex;
    }

    // Procedural Twilight Metropolis Panoramic Backdrop (Skyscrapers, Glowing Windows & Antenna Beacons)
    function createMetropolisBackdropTexture() {
      var c = document.createElement('canvas');
      c.width = 1024; c.height = 512;
      var ctx = c.getContext('2d');
      var grad = ctx.createLinearGradient(0, 0, 0, 512);
      grad.addColorStop(0, '#030712');
      grad.addColorStop(0.35, '#0b1329');
      grad.addColorStop(0.70, '#111d38');
      grad.addColorStop(1, '#1e293b');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 1024, 512);

      // Stars
      ctx.fillStyle = '#94a3b8';
      for (var s = 0; s < 110; s++) {
        var sx = (s * 89) % 1024, sy = (s * 43) % 180;
        ctx.fillRect(sx, sy, 1.2, 1.2);
      }

      // Distant towers
      ctx.fillStyle = '#0a1020';
      for (var b1 = 0; b1 < 36; b1++) {
        var bw1 = 28 + (b1 * 19) % 45;
        var bh1 = 120 + (b1 * 37) % 240;
        var bx1 = b1 * 30 - 15;
        ctx.fillRect(bx1, 512 - bh1, bw1, bh1);
      }

      // Mid-ground skyscrapers with glowing windows
      for (var b2 = 0; b2 < 28; b2++) {
        var bw2 = 36 + (b2 * 23) % 42;
        var bh2 = 140 + (b2 * 43) % 280;
        var bx2 = b2 * 38;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(bx2, 512 - bh2, bw2, bh2);

        for (var wy = 512 - bh2 + 12; wy < 490; wy += 9) {
          for (var wx = bx2 + 5; wx < bx2 + bw2 - 6; wx += 7) {
            var winSeed = (wx * 11 + wy * 19) % 100;
            if (winSeed < 32) {
              ctx.fillStyle = winSeed < 14 ? '#fef08a' : winSeed < 24 ? '#38bdf8' : '#cbd5e1';
              ctx.globalAlpha = 0.75;
              ctx.fillRect(wx, wy, 4, 5);
              ctx.globalAlpha = 1.0;
            }
          }
        }

        if (bh2 > 250) {
          ctx.strokeStyle = '#334155';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(bx2 + bw2 / 2, 512 - bh2);
          ctx.lineTo(bx2 + bw2 / 2, 512 - bh2 - 28);
          ctx.stroke();
          ctx.fillStyle = '#ef4444';
          ctx.beginPath();
          ctx.arc(bx2 + bw2 / 2, 512 - bh2 - 28, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Atmospheric horizon mist
      var haze = ctx.createLinearGradient(0, 420, 0, 512);
      haze.addColorStop(0, 'rgba(15, 23, 42, 0)');
      haze.addColorStop(1, 'rgba(15, 23, 42, 0.95)');
      ctx.fillStyle = haze;
      ctx.fillRect(0, 420, 1024, 92);

      var tex = new THREE.CanvasTexture(c);
      tex.minFilter = THREE.LinearFilter;
      return tex;
    }

    // Procedural Whiteboard Scrum Pipeline Texture
    function createWhiteboardTexture() {
      var c = document.createElement('canvas');
      c.width = 512; c.height = 320;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(0, 0, 512, 320);

      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, 512, 36);
      ctx.font = 'bold 15px "Segoe UI", sans-serif';
      ctx.fillStyle = '#38bdf8';
      ctx.fillText('PACX QA AUTOMATION PIPELINE // SPRINT MATRIX', 14, 24);

      var colW = 512 / 4;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ['BACKLOG', 'RUNNING', 'GATE REVIEW', 'RELEASED'].forEach(function (title, idx) {
        var cx = idx * colW;
        ctx.beginPath(); ctx.moveTo(cx, 36); ctx.lineTo(cx, 320); ctx.stroke();
        ctx.font = 'bold 11px Consolas, monospace';
        ctx.fillStyle = '#475569';
        ctx.fillText(title, cx + 8, 54);
      });

      var stickies = [
        { col: 0, y: 70, color: '#fef08a', text: '#349 Stripe Pay', sub: 'autoClick 3DS' },
        { col: 0, y: 140, color: '#fed7aa', text: 'TH/MY Storefront', sub: '404 Check' },
        { col: 1, y: 70, color: '#bae6fd', text: 'pacx-auth-bot', sub: 'Xendit Accordion' },
        { col: 1, y: 145, color: '#fbcfe8', text: 'Multi-Task Purge', sub: 'CLI & UI bulk' },
        { col: 2, y: 70, color: '#fde047', text: 'Gate 2 Review', sub: 'Hugo Approval' },
        { col: 2, y: 150, color: '#ddd6fe', text: 'Gate 5 Close', sub: 'Audit & Sync' },
        { col: 3, y: 70, color: '#bbf7d0', text: 'Portal Admin', sub: '4/4 PASS SG/MY' },
        { col: 3, y: 140, color: '#bbf7d0', text: '2FA Vault TOTP', sub: 'Auto-fill OK' },
      ];
      stickies.forEach(function (st) {
        var sx = st.col * colW + 8;
        ctx.fillStyle = st.color;
        ctx.fillRect(sx, st.y, colW - 16, 54);
        ctx.strokeStyle = 'rgba(0,0,0,0.15)';
        ctx.strokeRect(sx, st.y, colW - 16, 54);
        ctx.font = 'bold 10.5px "Segoe UI", sans-serif';
        ctx.fillStyle = '#0f172a';
        ctx.fillText(st.text, sx + 5, st.y + 20);
        ctx.font = '9px "Segoe UI", sans-serif';
        ctx.fillStyle = '#475569';
        ctx.fillText(st.sub, sx + 5, st.y + 40);
      });

      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(20, 272);
      ctx.lineTo(490, 272);
      ctx.stroke();
      ctx.fillStyle = '#3b82f6';
      ctx.beginPath();
      ctx.moveTo(490, 267); ctx.lineTo(502, 272); ctx.lineTo(490, 277); ctx.fill();
      ctx.font = 'bold 10px Consolas, monospace';
      ctx.fillText('TRIGGER ──> RETEST ──> EVIDENCE ──> GATE 2 ──> GATE 5 ──> CLOSE', 24, 298);

      var tex = new THREE.CanvasTexture(c);
      tex.minFilter = THREE.LinearFilter;
      return tex;
    }

    // Base Architectural Platform + Dark Walnut Parquet Floor + Glowing Tech Rings
    var parquetTex = createProceduralParquetTexture();
    var mainFloor = new THREE.Mesh(
      new THREE.CylinderGeometry(25, 26, 0.44, 64),
      new THREE.MeshStandardMaterial({
        map: parquetTex,
        roughness: 0.42,
        metalness: 0.18,
      })
    );
    mainFloor.position.y = -0.23;
    mainFloor.receiveShadow = true;
    scene.add(mainFloor);

    var outerFloorRing = new THREE.Mesh(
      new THREE.RingGeometry(24.3, 24.65, 64),
      new THREE.MeshBasicMaterial({ color: 0x1d4ed8, side: THREE.DoubleSide, transparent: true, opacity: 0.45 })
    );
    outerFloorRing.rotation.x = -Math.PI / 2;
    outerFloorRing.position.y = 0.008;
    scene.add(outerFloorRing);

    var hubFloorRing = new THREE.Mesh(
      new THREE.RingGeometry(4.6, 4.72, 48),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.32 })
    );
    hubFloorRing.rotation.x = -Math.PI / 2;
    hubFloorRing.position.y = 0.01;
    scene.add(hubFloorRing);

    var grid = new THREE.GridHelper(48, 48, 0x1e3a8a, 0x131c2e);
    grid.position.y = 0.005;
    scene.add(grid);

    // Shared High-Res Procedural Terminal Texture for Monitors (512x320 updated at 10fps)
    var termCanvas = document.createElement('canvas');
    termCanvas.width = 512; termCanvas.height = 320;
    var termCtx = termCanvas.getContext('2d');
    var termTexture = new THREE.CanvasTexture(termCanvas);
    termTexture.minFilter = THREE.LinearFilter;
    var lastTermUpdate = 0;

    function updateTerminalCanvas(time, payload) {
      if (time - lastTermUpdate < 0.12) return;
      lastTermUpdate = time;
      termCtx.fillStyle = '#050b16';
      termCtx.fillRect(0, 0, 512, 320);
      // Top IDE title bar
      termCtx.fillStyle = '#0f172a';
      termCtx.fillRect(0, 0, 512, 28);
      termCtx.fillStyle = '#ef4444'; termCtx.beginPath(); termCtx.arc(16, 14, 5, 0, Math.PI * 2); termCtx.fill();
      termCtx.fillStyle = '#f59e0b'; termCtx.beginPath(); termCtx.arc(32, 14, 5, 0, Math.PI * 2); termCtx.fill();
      termCtx.fillStyle = '#10b981'; termCtx.beginPath(); termCtx.arc(48, 14, 5, 0, Math.PI * 2); termCtx.fill();
      termCtx.fillStyle = '#38bdf8';
      termCtx.font = 'bold 13px Consolas, monospace';
      termCtx.fillText('PACX-QA TELEMETRY STREAM // LIVE', 68, 19);

      termCtx.font = '14px Consolas, monospace';
      var evs = (payload && payload.events) || [];
      for (var i = 0; i < 9; i++) {
        var ev = evs[i];
        termCtx.fillStyle = i === 0 ? '#38bdf8' : i % 2 === 0 ? '#34d399' : '#cbd5e1';
        var line = ev ? ('> [' + ev.eventType + '] ' + ev.message.slice(0, 44)) : ('> awaiting telemetry stream #' + (i + 1));
        termCtx.fillText(line, 14, 54 + i * 26);
      }
      // Animated activity wave bar at bottom
      var barW = Math.floor(140 + Math.sin(time * 4) * 90);
      termCtx.fillStyle = '#1e293b';
      termCtx.fillRect(14, 292, 484, 14);
      termCtx.fillStyle = '#3b82f6';
      termCtx.fillRect(14, 292, barW, 14);
      termTexture.needsUpdate = true;
    }

    // Shared Geometries & Materials (Zero per-frame allocation)
    var sharedGeo = {
      deskTop: new THREE.BoxGeometry(1.50, 0.06, 0.78),
      deskMat: new THREE.BoxGeometry(1.06, 0.012, 0.46),
      deskLedFront: new THREE.BoxGeometry(1.51, 0.022, 0.022),
      deskLeg: new THREE.CylinderGeometry(0.032, 0.032, 0.72, 10),
      deskFoot: new THREE.BoxGeometry(0.08, 0.025, 0.68),
      keyboardBase: new THREE.BoxGeometry(0.40, 0.022, 0.15),
      keyboardGlow: new THREE.PlaneGeometry(0.36, 0.11),
      mouseBody: new THREE.BoxGeometry(0.075, 0.022, 0.115),
      pcCase: new THREE.BoxGeometry(0.19, 0.38, 0.36),
      pcGlass: new THREE.PlaneGeometry(0.30, 0.28),
      mugBody: new THREE.CylinderGeometry(0.042, 0.036, 0.095, 12),
      monStand: new THREE.CylinderGeometry(0.022, 0.032, 0.22, 10),
      monBase: new THREE.BoxGeometry(0.22, 0.016, 0.15),
      monPanel: new THREE.BoxGeometry(0.56, 0.35, 0.032),
      monScreen: new THREE.PlaneGeometry(0.52, 0.31),
      monCam: new THREE.BoxGeometry(0.06, 0.018, 0.025),
      laptopBase: new THREE.BoxGeometry(0.30, 0.012, 0.20),
      laptopScreen: new THREE.BoxGeometry(0.30, 0.19, 0.012),
      laptopStand: new THREE.BoxGeometry(0.22, 0.08, 0.15),
      lampBase: new THREE.CylinderGeometry(0.045, 0.052, 0.016, 12),
      lampPole: new THREE.CylinderGeometry(0.008, 0.008, 0.22, 8),
      lampHead: new THREE.ConeGeometry(0.042, 0.065, 12),
      rackBody: new THREE.BoxGeometry(1.10, 2.45, 0.92),
      rackDoor: new THREE.PlaneGeometry(0.98, 2.30),
      rackBlade: new THREE.BoxGeometry(0.96, 0.082, 0.82),
      coolerBase: new THREE.CylinderGeometry(0.22, 0.24, 0.82, 16),
      coolerBottle: new THREE.CylinderGeometry(0.18, 0.18, 0.44, 16),
      coolerBottleTop: new THREE.ConeGeometry(0.18, 0.12, 16),
      barCounter: new THREE.BoxGeometry(2.5, 0.96, 0.74),
      barTop: new THREE.BoxGeometry(2.6, 0.06, 0.82),
      espressoBody: new THREE.BoxGeometry(0.48, 0.40, 0.36),
      planterPot: new THREE.CylinderGeometry(0.28, 0.20, 0.58, 16),
      planterSoil: new THREE.CylinderGeometry(0.26, 0.26, 0.04, 16),
      leafStem: new THREE.CylinderGeometry(0.012, 0.006, 0.65, 8),
      leafBlade: new THREE.BoxGeometry(0.26, 0.008, 0.38),
      wbBoard: new THREE.BoxGeometry(1.85, 1.15, 0.035),
      wbFrame: new THREE.BoxGeometry(1.92, 1.22, 0.04),
      wbStand: new THREE.CylinderGeometry(0.02, 0.02, 1.62, 8),
      wbFoot: new THREE.BoxGeometry(0.05, 0.04, 0.56),
      baffle: new THREE.BoxGeometry(7.2, 0.22, 0.05),
      lightStrip: new THREE.BoxGeometry(5.0, 0.032, 0.05),
      deskSignBoard: new THREE.BoxGeometry(1.02, 0.25, 0.022),
      deskSignFace: new THREE.PlaneGeometry(0.98, 0.22),
      chairSeat: new THREE.BoxGeometry(0.46, 0.065, 0.44),
      chairBack: new THREE.BoxGeometry(0.44, 0.56, 0.055),
      chairHeadrest: new THREE.BoxGeometry(0.28, 0.13, 0.05),
      chairArm: new THREE.BoxGeometry(0.05, 0.03, 0.28),
      chairArmPost: new THREE.CylinderGeometry(0.02, 0.02, 0.18, 8),
      chairStem: new THREE.CylinderGeometry(0.038, 0.038, 0.42, 10),
      chairBase: new THREE.CylinderGeometry(0.28, 0.28, 0.03, 12),
      torso: new THREE.BoxGeometry(0.35, 0.47, 0.21),
      collar: new THREE.BoxGeometry(0.26, 0.06, 0.22),
      chestBadge: new THREE.PlaneGeometry(0.085, 0.055),
      head: new THREE.SphereGeometry(0.16, 20, 20),
      hairCap: new THREE.SphereGeometry(0.168, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.58),
      visor: new THREE.BoxGeometry(0.23, 0.058, 0.06),
      earCup: new THREE.CylinderGeometry(0.048, 0.048, 0.035, 12),
      micBoom: new THREE.CylinderGeometry(0.008, 0.008, 0.14, 6),
      crown: new THREE.CylinderGeometry(0.11, 0.09, 0.07, 8),
      upperArm: new THREE.CylinderGeometry(0.052, 0.045, 0.24, 10),
      foreArm: new THREE.CylinderGeometry(0.044, 0.038, 0.23, 10),
      hand: new THREE.SphereGeometry(0.042, 10, 10),
      thigh: new THREE.CylinderGeometry(0.07, 0.06, 0.36, 10),
      shin: new THREE.CylinderGeometry(0.058, 0.048, 0.34, 10),
      shoe: new THREE.BoxGeometry(0.10, 0.06, 0.18),
      beacon: new THREE.OctahedronGeometry(0.135, 0),
      beaconRing: new THREE.TorusGeometry(0.19, 0.014, 8, 24),
      ring: new THREE.RingGeometry(0.96, 1.14, 36),
      selectRing: new THREE.RingGeometry(1.20, 1.34, 36),
      auraCyl: new THREE.CylinderGeometry(1.18, 1.18, 1.65, 28, 1, true),
      roomCornerPost: new THREE.CylinderGeometry(0.055, 0.055, 0.64, 10),
      roomPostCap: new THREE.SphereGeometry(0.075, 10, 10),
      hitBox: new THREE.BoxGeometry(1.75, 2.2, 1.75),
      packet: new THREE.SphereGeometry(0.105, 12, 12),
    };
    var sharedMat = {
      darkMetal: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.42, metalness: 0.62 }),
      chromeMetal: new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.28, metalness: 0.78 }),
      silverMetal: new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.24, metalness: 0.82 }),
      glassDoor: new THREE.MeshStandardMaterial({ color: 0x0284c7, transparent: true, opacity: 0.30, roughness: 0.08, metalness: 0.2 }),
      waterBlue: new THREE.MeshStandardMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.58, roughness: 0.12, metalness: 0.05 }),
      leafGreen: new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.55, metalness: 0.05 }),
      potMat: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.35, metalness: 0.2 }),
      warmLight: new THREE.MeshStandardMaterial({ color: 0xfef08a, emissive: 0xfde047, emissiveIntensity: 0.88, roughness: 0.2 }),
      woodBar: new THREE.MeshStandardMaterial({ color: 0x2e1e16, roughness: 0.48, metalness: 0.1 }),
      deskTop: new THREE.MeshStandardMaterial({ color: 0x263349, roughness: 0.45, metalness: 0.25 }),
      deskMat: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.85, metalness: 0.08 }),
      pcCase: new THREE.MeshStandardMaterial({ color: 0x0b1120, roughness: 0.35, metalness: 0.7 }),
      mug: new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.3, metalness: 0.1 }),
      skin: new THREE.MeshStandardMaterial({ color: 0xfdba74, roughness: 0.52 }),
      hair: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.65 }),
      pants: new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.68 }),
      shoe: new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.5, metalness: 0.3 }),
      gold: new THREE.MeshStandardMaterial({ color: 0xfbbf24, emissive: 0xd97706, emissiveIntensity: 0.45, roughness: 0.25, metalness: 0.8 }),
      selectRing: new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.88 }),
      aura: new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.11, depthWrite: false }),
      invisible: new THREE.MeshBasicMaterial({ visible: false }),
    };

    // Build Permanent 3D Architecture, Backdrop, Datacenter, Lounge & Biophilic Props
    function buildPermanentOfficeEnvironment(targetScene) {
      var envGroup = new THREE.Group();
      targetScene.add(envGroup);

      var animatedLeds = [];

      // 1. Panoramic Cityscape Backdrop at North (-Z)
      var cityBackdropTex = createMetropolisBackdropTexture();
      var cityGeo = new THREE.CylinderGeometry(28, 28, 16, 36, 1, true, Math.PI * 0.58, Math.PI * 0.84);
      var cityMat = new THREE.MeshBasicMaterial({ map: cityBackdropTex, side: THREE.BackSide });
      var cityMesh = new THREE.Mesh(cityGeo, cityMat);
      cityMesh.position.set(0, 7.5, 0);
      envGroup.add(cityMesh);

      // 2. Panoramic Architectural Glass Curtain Wall (along arc radius ~25.0, -Z)
      var windowGroup = new THREE.Group();
      var glassMat = new THREE.MeshStandardMaterial({
        color: 0x0a1628,
        transparent: true,
        opacity: 0.24,
        roughness: 0.12,
        metalness: 0.35,
        side: THREE.DoubleSide,
      });
      var arcStart = Math.PI * 0.62, arcEnd = Math.PI * 1.38;
      var stepAngle = (arcEnd - arcStart) / 10;
      for (var i = 0; i <= 10; i++) {
        var ang = arcStart + i * stepAngle;
        var mx = Math.cos(ang) * 25.0;
        var mz = Math.sin(ang) * 25.0;
        var mullion = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 7.8, 8), sharedMat.darkMetal);
        mullion.position.set(mx, 3.8, mz);
        windowGroup.add(mullion);

        if (i < 10) {
          var nextAng = ang + stepAngle;
          var midAng = (ang + nextAng) * 0.5;
          var gPanelW = 25.0 * stepAngle * 1.02;
          var gPanel = new THREE.Mesh(new THREE.PlaneGeometry(gPanelW, 7.2), glassMat);
          gPanel.position.set(Math.cos(midAng) * 25.0, 3.8, Math.sin(midAng) * 25.0);
          gPanel.rotation.y = -midAng + Math.PI / 2;
          windowGroup.add(gPanel);
        }
      }
      var topBeam = new THREE.Mesh(
        new THREE.TorusGeometry(25.0, 0.09, 8, 36, Math.PI * 0.76),
        sharedMat.darkMetal
      );
      topBeam.rotation.x = Math.PI / 2;
      topBeam.rotation.z = Math.PI * 0.12;
      topBeam.position.y = 7.55;
      windowGroup.add(topBeam);
      envGroup.add(windowGroup);

      // (Đã dọn dẹp bóng đèn tuýp và thanh treo trần phía trên để tầm nhìn 3D luôn thông thoáng, không bị che khuất)

      // 4. Datacenter Zone (North-West, ~X = -16.5, Z = -14.5)
      var rackGroup = new THREE.Group();
      rackGroup.position.set(-16.5, 0, -14.5);
      rackGroup.rotation.y = 0.45;

      var serverPlat = new THREE.Mesh(
        new THREE.BoxGeometry(3.6, 0.08, 2.0),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.5, metalness: 0.6 })
      );
      serverPlat.position.y = 0.04;
      rackGroup.add(serverPlat);

      var hazardEdge = new THREE.Mesh(
        new THREE.BoxGeometry(3.64, 0.03, 0.06),
        new THREE.MeshBasicMaterial({ color: 0xf59e0b })
      );
      hazardEdge.position.set(0, 0.075, 0.98);
      rackGroup.add(hazardEdge);

      for (var rx of [-0.85, 0.85]) {
        var rack = new THREE.Group();
        rack.position.set(rx, 0.08, 0);

        var rBody = new THREE.Mesh(sharedGeo.rackBody, sharedMat.darkMetal);
        rBody.position.y = 1.23;
        rBody.castShadow = true;
        rack.add(rBody);

        var rDoor = new THREE.Mesh(sharedGeo.rackDoor, sharedMat.glassDoor);
        rDoor.position.set(0, 1.23, 0.465);
        rack.add(rDoor);

        var glowBar = new THREE.Mesh(
          new THREE.BoxGeometry(0.02, 2.15, 0.02),
          new THREE.MeshBasicMaterial({ color: 0x06b6d4 })
        );
        glowBar.position.set(-0.44, 1.23, 0.42);
        rack.add(glowBar);

        for (var by = 0.28; by < 2.25; by += 0.16) {
          var blade = new THREE.Mesh(sharedGeo.rackBlade, sharedMat.pcCase);
          blade.position.set(0, by, 0.02);
          rack.add(blade);

          for (var lx of [-0.34, -0.22, 0.18, 0.32]) {
            var ledM = new THREE.MeshBasicMaterial({ color: 0x10b981 });
            var ledMesh = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.016, 0.01), ledM);
            ledMesh.position.set(lx, by, 0.44);
            rack.add(ledMesh);
            animatedLeds.push({ mat: ledM, seed: Math.random() });
          }
        }
        rackGroup.add(rack);
      }
      envGroup.add(rackGroup);

      // 5. Tech Lounge, Coffee Bar & Water Cooler (North-East, ~X = 16.5, Z = -14.5)
      var loungeGroup = new THREE.Group();
      loungeGroup.position.set(16.5, 0, -14.5);
      loungeGroup.rotation.y = -0.45;

      var barBase = new THREE.Mesh(sharedGeo.barCounter, sharedMat.darkMetal);
      barBase.position.y = 0.48;
      loungeGroup.add(barBase);
      var barTop = new THREE.Mesh(sharedGeo.barTop, sharedMat.woodBar);
      barTop.position.y = 0.98;
      loungeGroup.add(barTop);

      var espresso = new THREE.Mesh(sharedGeo.espressoBody, sharedMat.silverMetal);
      espresso.position.set(-0.58, 1.20, 0);
      loungeGroup.add(espresso);

      var cup1 = new THREE.Mesh(sharedGeo.mugBody, sharedMat.mug);
      cup1.position.set(-0.58, 1.05, 0.22);
      loungeGroup.add(cup1);
      var cup2 = new THREE.Mesh(sharedGeo.mugBody, sharedMat.mug);
      cup2.position.set(-0.44, 1.05, 0.22);
      loungeGroup.add(cup2);

      var coolerGroup = new THREE.Group();
      coolerGroup.position.set(0.78, 0, 0);
      var coolBase = new THREE.Mesh(sharedGeo.coolerBase, sharedMat.mug);
      coolBase.position.y = 0.41;
      coolerGroup.add(coolBase);
      var coolBottle = new THREE.Mesh(sharedGeo.coolerBottle, sharedMat.waterBlue);
      coolBottle.position.y = 1.05;
      coolerGroup.add(coolBottle);
      var coolTop = new THREE.Mesh(sharedGeo.coolerBottleTop, sharedMat.waterBlue);
      coolTop.position.y = 1.30;
      coolerGroup.add(coolTop);

      var spigotRed = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.06), new THREE.MeshBasicMaterial({ color: 0xef4444 }));
      spigotRed.position.set(-0.06, 0.65, 0.24);
      coolerGroup.add(spigotRed);
      var spigotBlue = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.06), new THREE.MeshBasicMaterial({ color: 0x3b82f6 }));
      spigotBlue.position.set(0.06, 0.65, 0.24);
      coolerGroup.add(spigotBlue);
      loungeGroup.add(coolerGroup);

      envGroup.add(loungeGroup);

      // 6. Agile QA Scrum Whiteboard on Wheels (~X = -13.0, Z = 5.5, rotated 0.58 rad)
      var wbGroup = new THREE.Group();
      wbGroup.position.set(-13.0, 0, 5.5);
      wbGroup.rotation.y = 0.58;

      for (var wbx of [-0.92, 0.92]) {
        var leg = new THREE.Mesh(sharedGeo.wbStand, sharedMat.silverMetal);
        leg.position.set(wbx, 0.81, 0);
        wbGroup.add(leg);
        var foot = new THREE.Mesh(sharedGeo.wbFoot, sharedMat.darkMetal);
        foot.position.set(wbx, 0.03, 0);
        wbGroup.add(foot);
        for (var wz of [-0.24, 0.24]) {
          var wh = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.03, 10), sharedMat.darkMetal);
          wh.rotation.z = Math.PI / 2;
          wh.position.set(wbx, 0.025, wz);
          wbGroup.add(wh);
        }
      }
      var tray = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.02, 0.12), sharedMat.silverMetal);
      tray.position.set(0, 0.52, 0.06);
      wbGroup.add(tray);

      var wbFrame = new THREE.Mesh(sharedGeo.wbFrame, sharedMat.darkMetal);
      wbFrame.position.set(0, 1.18, 0);
      wbGroup.add(wbFrame);

      var wbTex = createWhiteboardTexture();
      var wbBoardMat = new THREE.MeshBasicMaterial({ map: wbTex });
      var wbBoard = new THREE.Mesh(sharedGeo.wbBoard, wbBoardMat);
      wbBoard.position.set(0, 1.18, 0.015);
      wbGroup.add(wbBoard);

      envGroup.add(wbGroup);

      // 7. Biophilic Luxury Tropical Plants (6 locations)
      var plantCoords = [
        [-18.5, 0, -3.5],
        [18.5, 0, -3.5],
        [-7.5, 0, -18.0],
        [7.5, 0, -18.0],
        [-13.5, 0, 11.5],
        [13.5, 0, 11.5],
      ];
      plantCoords.forEach(function (coords) {
        var plant = new THREE.Group();
        plant.position.set(coords[0], 0, coords[2]);

        var pot = new THREE.Mesh(sharedGeo.planterPot, sharedMat.potMat);
        pot.position.y = 0.29;
        pot.castShadow = true;
        plant.add(pot);

        var soil = new THREE.Mesh(sharedGeo.planterSoil, sharedMat.darkMetal);
        soil.position.y = 0.56;
        plant.add(soil);

        for (var li = 0; li < 7; li++) {
          var lang = (li / 7) * Math.PI * 2;
          var stemGroup = new THREE.Group();
          stemGroup.position.set(0, 0.56, 0);
          stemGroup.rotation.y = lang;
          stemGroup.rotation.z = 0.35 + (li % 3) * 0.12;

          var stem = new THREE.Mesh(sharedGeo.leafStem, sharedMat.leafGreen);
          stem.position.y = 0.32;
          stemGroup.add(stem);

          var leaf = new THREE.Mesh(sharedGeo.leafBlade, sharedMat.leafGreen);
          leaf.position.set(0, 0.62, 0);
          leaf.rotation.x = 0.25;
          stemGroup.add(leaf);

          plant.add(stemGroup);
        }
        envGroup.add(plant);
      });

      return {
        group: envGroup,
        animatedLeds: animatedLeds,
      };
    }

    var envState = buildPermanentOfficeEnvironment(scene);

    var roomsGroup = new THREE.Group();
    var workstationsGroup = new THREE.Group();
    var connectionsGroup = new THREE.Group();
    scene.add(roomsGroup);
    scene.add(workstationsGroup);
    scene.add(connectionsGroup);

    var roomMeshes = new Map();       // roomId -> THREE.Group
    var wsInstances = new Map();      // agentId -> wsObject
    var connInstances = new Map();    // connId -> connObject

    function drawRoomSignCanvas(canvas, roomData) {
      var ctx = canvas.getContext('2d');
      var w = canvas.width, h = canvas.height;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(8, 14, 28, 0.92)';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = roomData.color || '#3b82f6';
      ctx.lineWidth = 5;
      ctx.strokeRect(3, 3, w - 6, h - 6);

      ctx.fillStyle = roomData.color || '#38bdf8';
      ctx.fillRect(14, 16, 10, h - 32);

      ctx.font = 'bold 26px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      var title = String(roomData.name || roomData.id).slice(0, 34);
      ctx.fillText(title, 36, 46);

      ctx.font = '600 19px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#93c5fd';
      var sub = 'Bàn: ' + (roomData.agentCount || 0) + '  •  Đang chạy: ' + (roomData.activeCount || 0) + '  •  ' + (roomData.kind || 'ROOM');
      ctx.fillText(sub, 36, 80);
    }

    function buildOrUpdateRoom(roomData) {
      var sig = [roomData.name, roomData.agentCount, roomData.activeCount, roomData.color, roomData.size[0], roomData.size[1]].join('|');
      var existing = roomMeshes.get(roomData.id);
      if (existing) {
        existing.userData.goalPos.set(roomData.center[0], 0, roomData.center[2]);
        if (existing.userData.sig !== sig && existing.userData.signCanvas) {
          existing.userData.sig = sig;
          drawRoomSignCanvas(existing.userData.signCanvas, roomData);
          existing.userData.signTex.needsUpdate = true;
        }
        return existing;
      }
      var g = new THREE.Group();
      g.position.set(roomData.center[0], 0, roomData.center[2]);
      var rColor = new THREE.Color(roomData.color || '#3b82f6');
      var w = roomData.size[0], d = roomData.size[1];

      // Outer beveled platform base
      var basePad = new THREE.Mesh(
        new THREE.BoxGeometry(w + 0.18, 0.055, d + 0.18),
        new THREE.MeshStandardMaterial({ color: 0x0f172a, roughness: 0.6, metalness: 0.35 })
      );
      basePad.position.y = 0.027;
      basePad.receiveShadow = true;
      g.add(basePad);

      // Inner recessed floor surface
      var innerPad = new THREE.Mesh(
        new THREE.BoxGeometry(Math.max(0.5, w - 0.12), 0.03, Math.max(0.5, d - 0.12)),
        new THREE.MeshStandardMaterial({ color: 0x131d31, roughness: 0.72, metalness: 0.18 })
      );
      innerPad.position.y = 0.052;
      innerPad.receiveShadow = true;
      g.add(innerPad);

      // Glowing room border frame
      var edgesGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(w + 0.20, 0.09, d + 0.20));
      var border = new THREE.LineSegments(
        edgesGeo,
        new THREE.LineBasicMaterial({ color: rColor, transparent: true, opacity: 0.78 })
      );
      border.position.y = 0.048;
      g.add(border);

      // 4 Architectural Corner Pillars with Glowing Caps
      var capMat = new THREE.MeshStandardMaterial({ color: rColor, emissive: rColor, emissiveIntensity: 0.65, roughness: 0.25 });
      var hw = w * 0.5 - 0.06, hd = d * 0.5 - 0.06;
      [[-hw, -hd], [hw, -hd], [-hw, hd], [hw, hd]].forEach(function (pt) {
        var post = new THREE.Mesh(sharedGeo.roomCornerPost, sharedMat.darkMetal);
        post.position.set(pt[0], 0.34, pt[1]);
        g.add(post);
        var cap = new THREE.Mesh(sharedGeo.roomPostCap, capMat);
        cap.position.set(pt[0], 0.68, pt[1]);
        g.add(cap);
      });

      // Frosted Glass Back Partition Wall
      var glassW = Math.max(1.2, w - 0.45);
      var glassWall = new THREE.Mesh(
        new THREE.BoxGeometry(glassW, 0.52, 0.03),
        new THREE.MeshStandardMaterial({ color: rColor, transparent: true, opacity: 0.14, roughness: 0.15, metalness: 0.2 })
      );
      glassWall.position.set(0, 0.32, -hd);
      g.add(glassWall);

      // 3D Room Title Signplate mounted above the back glass wall
      var signCanvas = document.createElement('canvas');
      signCanvas.width = 512; signCanvas.height = 104;
      drawRoomSignCanvas(signCanvas, roomData);
      var signTex = new THREE.CanvasTexture(signCanvas);
      signTex.minFilter = THREE.LinearFilter;
      var signW = Math.min(Math.max(2.2, w * 0.68), 4.2);
      var signMat = new THREE.MeshBasicMaterial({ map: signTex, side: THREE.DoubleSide });
      var signMesh = new THREE.Mesh(new THREE.PlaneGeometry(signW, 0.54), signMat);
      signMesh.position.set(0, 0.88, -hd);
      g.add(signMesh);

      g.userData = {
        goalPos: new THREE.Vector3(roomData.center[0], 0, roomData.center[2]),
        sig: sig,
        signCanvas: signCanvas,
        signTex: signTex,
      };
      roomsGroup.add(g);
      roomMeshes.set(roomData.id, g);
      return g;
    }

    function drawDeskNameplate(canvas, agent) {
      var ctx = canvas.getContext('2d');
      var w = canvas.width, h = canvas.height;
      var stMeta = STATE_META[agent.status] || STATE_META.UNKNOWN;
      ctx.clearRect(0, 0, w, h);
      ctx.fillStyle = '#070d19';
      ctx.fillRect(0, 0, w, h);
      ctx.strokeStyle = stMeta.css || '#38bdf8';
      ctx.lineWidth = 5;
      ctx.strokeRect(2.5, 2.5, w - 5, h - 5);

      // Status dot + Name
      ctx.fillStyle = stMeta.css || '#38bdf8';
      ctx.beginPath();
      ctx.arc(22, 32, 9, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = 'bold 24px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#f8fafc';
      var nameTxt = (agent.icon ? agent.icon + ' ' : '') + String(agent.shortName || agent.name || agent.id).slice(0, 19);
      ctx.fillText(nameTxt, 40, 40);

      // Status pill on right
      ctx.fillStyle = stMeta.css || '#38bdf8';
      ctx.font = 'bold 17px Consolas, monospace';
      ctx.fillText(stMeta.label, w - 115, 38);

      // Second line: Role & AI model
      ctx.font = '600 17px "Segoe UI", system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      var subTxt = String(agent.role || '') + (agent.ai ? ' · ' + agent.ai : '');
      ctx.fillText(subTxt.slice(0, 38), 16, 74);
    }

    function createWorkstationInstance(placement) {
      var agent = placement.agent;
      var root = new THREE.Group();
      root.position.set(placement.pos[0], 0.05, placement.pos[2]);
      root.rotation.y = placement.rotY || 0;
      workstationsGroup.add(root);

      var roleColor = new THREE.Color(agent.color || '#38bdf8');
      var ringMat = new THREE.MeshBasicMaterial({ color: roleColor, side: THREE.DoubleSide, transparent: true, opacity: 0.42 });
      var ring = new THREE.Mesh(sharedGeo.ring, ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.02;
      root.add(ring);

      // 3D Selection & Hover Spotlight Ring + Holographic Aura
      var selectRing = new THREE.Mesh(sharedGeo.selectRing, sharedMat.selectRing);
      selectRing.rotation.x = -Math.PI / 2;
      selectRing.position.y = 0.026;
      selectRing.visible = false;
      root.add(selectRing);

      var auraMesh = new THREE.Mesh(sharedGeo.auraCyl, sharedMat.aura);
      auraMesh.position.y = 0.84;
      auraMesh.visible = false;
      root.add(auraMesh);

      // High-Detail Desk
      var deskGroup = new THREE.Group();
      deskGroup.position.set(0, 0, 0.52);
      root.add(deskGroup);

      var deskTop = new THREE.Mesh(sharedGeo.deskTop, sharedMat.deskTop);
      deskTop.position.y = 0.72;
      deskTop.castShadow = true;
      deskTop.receiveShadow = true;
      deskGroup.add(deskTop);

      var deskMatMesh = new THREE.Mesh(sharedGeo.deskMat, sharedMat.deskMat);
      deskMatMesh.position.set(-0.06, 0.755, -0.06);
      deskGroup.add(deskMatMesh);

      var ledMat = new THREE.MeshStandardMaterial({ color: roleColor, emissive: roleColor, emissiveIntensity: 0.85, roughness: 0.2 });
      var deskLed = new THREE.Mesh(sharedGeo.deskLedFront, ledMat);
      deskLed.position.set(0, 0.72, 0.395);
      deskGroup.add(deskLed);

      for (var lx of [-0.65, 0.65]) {
        var foot = new THREE.Mesh(sharedGeo.deskFoot, sharedMat.darkMetal);
        foot.position.set(lx, 0.02, 0);
        deskGroup.add(foot);
        for (var lz of [-0.28, 0.28]) {
          var leg = new THREE.Mesh(sharedGeo.deskLeg, sharedMat.darkMetal);
          leg.position.set(lx, 0.36, lz);
          deskGroup.add(leg);
        }
      }

      // 3D Keyboard, Mouse, PC Tower & Coffee Mug on Desk
      var kbBase = new THREE.Mesh(sharedGeo.keyboardBase, sharedMat.darkMetal);
      kbBase.position.set(-0.08, 0.766, -0.15);
      deskGroup.add(kbBase);
      var kbGlow = new THREE.Mesh(sharedGeo.keyboardGlow, ledMat);
      kbGlow.rotation.x = -Math.PI / 2;
      kbGlow.position.set(-0.08, 0.779, -0.15);
      deskGroup.add(kbGlow);

      var mouse = new THREE.Mesh(sharedGeo.mouseBody, sharedMat.chromeMetal);
      mouse.position.set(0.22, 0.765, -0.15);
      deskGroup.add(mouse);

      var pcTower = new THREE.Mesh(sharedGeo.pcCase, sharedMat.pcCase);
      pcTower.position.set(0.58, 0.94, 0.04);
      pcTower.castShadow = true;
      deskGroup.add(pcTower);
      var pcWindow = new THREE.Mesh(sharedGeo.pcGlass, ledMat);
      pcWindow.rotation.y = -Math.PI / 2;
      pcWindow.position.set(0.482, 0.94, 0.04);
      deskGroup.add(pcWindow);

      var mug = new THREE.Mesh(sharedGeo.mugBody, sharedMat.mug);
      mug.position.set(-0.56, 0.795, -0.14);
      deskGroup.add(mug);

      // 3D Angled Desk Nameplate on Front of Desk (readable when zooming in!)
      var deskSignCanvas = document.createElement('canvas');
      deskSignCanvas.width = 384; deskSignCanvas.height = 92;
      drawDeskNameplate(deskSignCanvas, agent);
      var deskSignTex = new THREE.CanvasTexture(deskSignCanvas);
      deskSignTex.minFilter = THREE.LinearFilter;
      var deskSignMat = new THREE.MeshBasicMaterial({ map: deskSignTex });
      var deskSignGroup = new THREE.Group();
      deskSignGroup.position.set(0, 0.82, 0.36);
      deskSignGroup.rotation.x = -0.28;
      var signBoard = new THREE.Mesh(sharedGeo.deskSignBoard, sharedMat.pcCase);
      deskSignGroup.add(signBoard);
      var signFace = new THREE.Mesh(sharedGeo.deskSignFace, deskSignMat);
      signFace.position.z = 0.013;
      deskSignGroup.add(signFace);
      deskGroup.add(deskSignGroup);

      // Dual Widescreen Monitors with Arms & Webcam Indicator
      var screenMat = new THREE.MeshStandardMaterial({
        map: termTexture,
        emissive: roleColor,
        emissiveIntensity: 0.45,
        roughness: 0.22,
      });
      for (var mCfg of [[-0.28, 0.12, 0.18], [0.24, 0.12, -0.18]]) {
        var mg = new THREE.Group();
        mg.position.set(mCfg[0], 0.75, mCfg[1]);
        mg.rotation.y = mCfg[2];
        var mBase = new THREE.Mesh(sharedGeo.monBase, sharedMat.darkMetal);
        mBase.position.y = 0.008;
        mg.add(mBase);
        var st = new THREE.Mesh(sharedGeo.monStand, sharedMat.chromeMetal);
        st.position.y = 0.11;
        mg.add(st);
        var pnl = new THREE.Mesh(sharedGeo.monPanel, sharedMat.pcCase);
        pnl.position.y = 0.28;
        pnl.castShadow = true;
        mg.add(pnl);
        var scr = new THREE.Mesh(sharedGeo.monScreen, screenMat);
        scr.position.set(0, 0.28, -0.017);
        scr.rotation.y = Math.PI;
        mg.add(scr);
        var cam = new THREE.Mesh(sharedGeo.monCam, ledMat);
        cam.position.set(0, 0.465, 0);
        mg.add(cam);
        deskGroup.add(mg);
      }

      // Ultra-Thin Open Laptop on Ergonomic Angled Aluminum Stand
      var laptopGroup = new THREE.Group();
      laptopGroup.position.set(0.56, 0.75, -0.12);
      laptopGroup.rotation.y = -0.32;
      var lapStand = new THREE.Mesh(sharedGeo.laptopStand, sharedMat.chromeMetal);
      lapStand.position.y = 0.04;
      laptopGroup.add(lapStand);
      var lapBase = new THREE.Mesh(sharedGeo.laptopBase, sharedMat.chromeMetal);
      lapBase.position.set(0, 0.08, 0);
      laptopGroup.add(lapBase);
      var lapKb = new THREE.Mesh(sharedGeo.keyboardGlow, ledMat);
      lapKb.rotation.x = -Math.PI / 2;
      lapKb.position.set(0, 0.088, 0.02);
      lapKb.scale.set(0.68, 0.68, 1);
      laptopGroup.add(lapKb);
      var lapScreen = new THREE.Mesh(sharedGeo.laptopScreen, sharedMat.chromeMetal);
      lapScreen.position.set(0, 0.175, -0.095);
      lapScreen.rotation.x = 0.28;
      laptopGroup.add(lapScreen);
      var lapDisp = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.17), screenMat);
      lapDisp.position.set(0, 0.175, -0.088);
      lapDisp.rotation.x = 0.28;
      laptopGroup.add(lapDisp);
      deskGroup.add(laptopGroup);

      // Articulated Designer Desk Lamp
      var lampGroup = new THREE.Group();
      lampGroup.position.set(-0.62, 0.75, 0.18);
      var lampBase = new THREE.Mesh(sharedGeo.lampBase, sharedMat.darkMetal);
      lampBase.position.y = 0.008;
      lampGroup.add(lampBase);
      var lampPole = new THREE.Mesh(sharedGeo.lampPole, sharedMat.chromeMetal);
      lampPole.position.set(0.04, 0.12, -0.04);
      lampPole.rotation.z = -0.22;
      lampGroup.add(lampPole);
      var lampHead = new THREE.Mesh(sharedGeo.lampHead, sharedMat.darkMetal);
      lampHead.position.set(0.09, 0.23, -0.08);
      lampHead.rotation.x = Math.PI / 3;
      lampGroup.add(lampHead);
      var lampBulb = new THREE.Mesh(new THREE.SphereGeometry(0.025, 8, 8), sharedMat.warmLight);
      lampBulb.position.set(0.09, 0.21, -0.07);
      lampGroup.add(lampBulb);
      deskGroup.add(lampGroup);

      // Ergonomic Executive Chair + Detailed Articulated Avatar
      var chairGroup = new THREE.Group();
      chairGroup.position.set(0, 0, -0.14);
      root.add(chairGroup);

      var cBase = new THREE.Mesh(sharedGeo.chairBase, sharedMat.darkMetal);
      cBase.position.y = 0.02;
      chairGroup.add(cBase);
      var cStem = new THREE.Mesh(sharedGeo.chairStem, sharedMat.chromeMetal);
      cStem.position.y = 0.22;
      chairGroup.add(cStem);
      var cSeat = new THREE.Mesh(sharedGeo.chairSeat, sharedMat.darkMetal);
      cSeat.position.y = 0.44;
      chairGroup.add(cSeat);
      var cBack = new THREE.Mesh(sharedGeo.chairBack, sharedMat.darkMetal);
      cBack.position.set(0, 0.74, -0.20);
      chairGroup.add(cBack);
      var cHead = new THREE.Mesh(sharedGeo.chairHeadrest, sharedMat.chromeMetal);
      cHead.position.set(0, 1.08, -0.19);
      chairGroup.add(cHead);
      for (var armSide of [-0.25, 0.25]) {
        var armPost = new THREE.Mesh(sharedGeo.chairArmPost, sharedMat.chromeMetal);
        armPost.position.set(armSide, 0.53, -0.04);
        chairGroup.add(armPost);
        var armPad = new THREE.Mesh(sharedGeo.chairArm, sharedMat.darkMetal);
        armPad.position.set(armSide, 0.62, 0.02);
        chairGroup.add(armPad);
      }

      var charGroup = new THREE.Group();
      charGroup.position.set(0, 0.48, 0);
      chairGroup.add(charGroup);

      var shirtMat = new THREE.MeshStandardMaterial({ color: roleColor, roughness: 0.42, metalness: 0.18 });
      for (var side of [-0.105, 0.105]) {
        var thigh = new THREE.Mesh(sharedGeo.thigh, sharedMat.pants);
        thigh.rotation.x = Math.PI / 2;
        thigh.position.set(side, 0.04, 0.15);
        charGroup.add(thigh);
        var shin = new THREE.Mesh(sharedGeo.shin, sharedMat.pants);
        shin.position.set(side, -0.14, 0.31);
        charGroup.add(shin);
        var shoe = new THREE.Mesh(sharedGeo.shoe, sharedMat.shoe);
        shoe.position.set(side, -0.31, 0.35);
        charGroup.add(shoe);
      }

      var torsoPivot = new THREE.Group();
      torsoPivot.position.set(0, 0.05, 0);
      charGroup.add(torsoPivot);

      var torso = new THREE.Mesh(sharedGeo.torso, shirtMat);
      torso.position.y = 0.23;
      torso.castShadow = true;
      torsoPivot.add(torso);

      var collar = new THREE.Mesh(sharedGeo.collar, sharedMat.darkMetal);
      collar.position.set(0, 0.45, 0);
      torsoPivot.add(collar);

      var badgeMesh = new THREE.Mesh(sharedGeo.chestBadge, ledMat);
      badgeMesh.position.set(0.09, 0.31, 0.108);
      torsoPivot.add(badgeMesh);

      var headPivot = new THREE.Group();
      headPivot.position.set(0, 0.50, 0);
      torsoPivot.add(headPivot);

      var head = new THREE.Mesh(sharedGeo.head, sharedMat.skin);
      head.position.y = 0.17;
      head.castShadow = true;
      headPivot.add(head);

      var hair = new THREE.Mesh(sharedGeo.hairCap, sharedMat.hair);
      hair.position.set(0, 0.18, -0.01);
      headPivot.add(hair);

      // Glowing Cyber Visor / Glasses (faces +Z towards monitors)
      var visor = new THREE.Mesh(sharedGeo.visor, ledMat);
      visor.position.set(0, 0.175, 0.138);
      headPivot.add(visor);

      // Headset Earcups & Mic
      for (var earX of [-0.162, 0.162]) {
        var ear = new THREE.Mesh(sharedGeo.earCup, sharedMat.chromeMetal);
        ear.rotation.z = Math.PI / 2;
        ear.position.set(earX, 0.17, 0);
        headPivot.add(ear);
      }
      var mic = new THREE.Mesh(sharedGeo.micBoom, sharedMat.chromeMetal);
      mic.rotation.x = Math.PI / 3;
      mic.position.set(-0.15, 0.12, 0.08);
      headPivot.add(mic);

      // Role Crown for Human Authority (Hugo)
      if (agent.type === 'HUMAN_AUTHORITY') {
        var crown = new THREE.Mesh(sharedGeo.crown, sharedMat.gold);
        crown.position.set(0, 0.35, 0);
        headPivot.add(crown);
      }

      function buildArm(isLeft) {
        var sPivot = new THREE.Group();
        sPivot.position.set(isLeft ? -0.215 : 0.215, 0.41, 0);
        torsoPivot.add(sPivot);
        var upper = new THREE.Mesh(sharedGeo.upperArm, shirtMat);
        upper.position.y = -0.12;
        sPivot.add(upper);
        var ePivot = new THREE.Group();
        ePivot.position.y = -0.24;
        sPivot.add(ePivot);
        var fore = new THREE.Mesh(sharedGeo.foreArm, sharedMat.skin);
        fore.position.y = -0.115;
        ePivot.add(fore);
        var hand = new THREE.Mesh(sharedGeo.hand, sharedMat.skin);
        hand.position.y = -0.235;
        ePivot.add(hand);
        return { sPivot: sPivot, ePivot: ePivot };
      }

      var leftArm = buildArm(true);
      var rightArm = buildArm(false);

      var beaconMat = new THREE.MeshStandardMaterial({
        color: roleColor,
        emissive: roleColor,
        emissiveIntensity: 0.75,
        roughness: 0.18,
        metalness: 0.55,
      });
      var beaconGroup = new THREE.Group();
      beaconGroup.position.set(0, 1.62, -0.08);
      var beaconCore = new THREE.Mesh(sharedGeo.beacon, beaconMat);
      beaconGroup.add(beaconCore);
      var beaconHalo = new THREE.Mesh(sharedGeo.beaconRing, ledMat);
      beaconHalo.rotation.x = Math.PI / 2;
      beaconGroup.add(beaconHalo);
      root.add(beaconGroup);

      var hitBox = new THREE.Mesh(sharedGeo.hitBox, sharedMat.invisible);
      hitBox.position.set(0, 0.98, 0.2);
      hitBox.userData = { hitKind: 'AGENT', agentId: agent.id };
      root.add(hitBox);

      var ws = {
        agentId: agent.id,
        agent: agent,
        root: root,
        goalPos: new THREE.Vector3(placement.pos[0], 0.05, placement.pos[2]),
        goalRotY: placement.rotY || 0,
        chairGroup: chairGroup,
        torsoPivot: torsoPivot,
        headPivot: headPivot,
        leftArm: leftArm,
        rightArm: rightArm,
        ringMat: ringMat,
        selectRing: selectRing,
        auraMesh: auraMesh,
        ledMat: ledMat,
        screenMat: screenMat,
        beacon: beaconGroup,
        beaconHalo: beaconHalo,
        beaconMat: beaconMat,
        shirtMat: shirtMat,
        deskSignCanvas: deskSignCanvas,
        deskSignTex: deskSignTex,
        deskSignSig: '',
        hitBox: hitBox,
        phaseOffset: Math.random() * Math.PI * 2,
      };
      wsInstances.set(agent.id, ws);
      return ws;
    }

    function applyWorkstationStateStyle(ws, agent) {
      ws.agent = agent;
      var stMeta = STATE_META[agent.status] || STATE_META.UNKNOWN;
      ws.ringMat.color.setHex(stMeta.hex);
      ws.beaconMat.color.setHex(stMeta.hex);
      ws.beaconMat.emissive.setHex(stMeta.hex);
      ws.ledMat.color.setHex(stMeta.hex);
      ws.ledMat.emissive.setHex(stMeta.hex);
      var activeStates = ['WORKING', 'PROCESSING', 'DELEGATING', 'FAILED', 'BLOCKED'];
      var isLoud = activeStates.indexOf(agent.status) !== -1;
      ws.ringMat.opacity = isLoud ? 0.72 : agent.status === 'WAITING' ? 0.52 : 0.25;
      ws.beaconMat.emissiveIntensity = isLoud ? 1.0 : agent.status === 'WAITING' ? 0.82 : 0.28;
      ws.ledMat.emissiveIntensity = isLoud ? 0.95 : agent.status === 'WAITING' ? 0.75 : 0.35;
      ws.screenMat.emissive.setHex(stMeta.hex);
      ws.screenMat.emissiveIntensity = isLoud ? 0.78 : 0.26;

      var nextSig = [agent.shortName, agent.status, agent.role, agent.ai].join('|');
      if (ws.deskSignSig !== nextSig && ws.deskSignCanvas) {
        ws.deskSignSig = nextSig;
        drawDeskNameplate(ws.deskSignCanvas, agent);
        ws.deskSignTex.needsUpdate = true;
      }
    }

    function createOrUpdateConnection(conn) {
      var existing = connInstances.get(conn.id);
      var p1 = new THREE.Vector3(conn.fromPos[0], 0.45, conn.fromPos[2]);
      var p2 = new THREE.Vector3(conn.toPos[0], 0.45, conn.toPos[2]);
      var mid = p1.clone().add(p2).multiplyScalar(0.5);
      mid.y = 1.2 + Math.min(2.2, p1.distanceTo(p2) * 0.14);
      var curve = new THREE.QuadraticBezierCurve3(p1, mid, p2);
      var cColor = new THREE.Color(conn.color || '#38bdf8');

      if (existing) {
        existing.conn = conn;
        existing.curve = curve;
        existing.line.geometry.setFromPoints(curve.getPoints(24));
        existing.lineMat.color.copy(cColor);
        existing.lineMat.opacity = conn.active ? 0.85 : 0.35;
        existing.packetMat.color.copy(cColor);
        existing.hitMesh.position.copy(mid);
        return existing;
      }

      var pts = curve.getPoints(24);
      var lineGeo = new THREE.BufferGeometry().setFromPoints(pts);
      var lineMat = new THREE.LineBasicMaterial({ color: cColor, transparent: true, opacity: conn.active ? 0.85 : 0.35 });
      var line = new THREE.Line(lineGeo, lineMat);
      connectionsGroup.add(line);

      var packetMat = new THREE.MeshBasicMaterial({ color: cColor });
      var packet = new THREE.Mesh(sharedGeo.packet, packetMat);
      connectionsGroup.add(packet);

      // Clickable midpoint sphere for raycasting connection inspection
      var hitMesh = new THREE.Mesh(new THREE.SphereGeometry(0.42, 8, 8), sharedMat.invisible);
      hitMesh.position.copy(mid);
      hitMesh.userData = { hitKind: 'CONNECTION', connId: conn.id };
      connectionsGroup.add(hitMesh);

      var inst = {
        id: conn.id,
        conn: conn,
        curve: curve,
        line: line,
        lineMat: lineMat,
        packet: packet,
        packetMat: packetMat,
        hitMesh: hitMesh,
        offset: Math.random(),
      };
      connInstances.set(conn.id, inst);
      return inst;
    }

    function syncSceneWithPayload(payload) {
      if (!payload || !payload.officeLayout) return;
      var layout = resolveActiveLayout(payload);

      // 1. Reconcile Rooms
      var nextRoomIds = new Set();
      (layout.rooms || []).forEach(function (r) {
        nextRoomIds.add(r.id);
        buildOrUpdateRoom(r);
      });
      roomMeshes.forEach(function (mesh, id) {
        if (!nextRoomIds.has(id)) {
          roomsGroup.remove(mesh);
          roomMeshes.delete(id);
        }
      });

      // 2. Reconcile Workstations & Floating HTML Labels
      var nextAgentIds = new Set();
      var labelsLayer = document.getElementById('labelsLayer');
      if (labelsLayer) {
        labelsLayer.className = 'labels-layer mode-' + labelMode;
      }
      var busyStates = ['WORKING', 'PROCESSING', 'DELEGATING', 'WAITING', 'FAILED', 'BLOCKED'];
      (layout.workstations || []).forEach(function (pl) {
        nextAgentIds.add(pl.agentId);
        var ws = wsInstances.get(pl.agentId);
        if (!ws) ws = createWorkstationInstance(pl);
        ws.goalPos.set(pl.pos[0], 0.05, pl.pos[2]);
        ws.goalRotY = pl.rotY || 0;
        applyWorkstationStateStyle(ws, pl.agent);

        if (labelsLayer) {
          var lbl = document.getElementById('lbl-' + pl.agentId);
          if (!lbl) {
            lbl = document.createElement('div');
            lbl.id = 'lbl-' + pl.agentId;
            lbl.onclick = function () { window.__selectAgent(pl.agentId, true); };
            labelsLayer.appendChild(lbl);
          }
          var a = pl.agent;
          var stMeta = STATE_META[a.status] || STATE_META.UNKNOWN;
          var isSelected = selection.kind === 'AGENT' && selection.id === a.id;
          var isHovered = hoveredAgentId === a.id;
          var isBusy = busyStates.indexOf(a.status) !== -1;
          lbl.className = 'char-label st-' + a.status +
            (isBusy ? ' is-busy' : '') +
            (isSelected ? ' selected' : '') +
            (isHovered ? ' is-hovered' : '');
          lbl.innerHTML =
            '<div class="cl-head">' +
              '<span style="display:inline-flex;align-items:center;gap:4px">' +
                '<i class="cl-dot" style="background:' + stMeta.css + ';box-shadow:0 0 5px ' + stMeta.css + '"></i>' +
                '<span>' + esc(a.icon || '🤖') + '</span>' +
                '<span class="cl-name">' + esc(a.shortName || a.name) + '</span>' +
              '</span>' +
              '<span class="cl-badge ' + stMeta.badge + '">' + esc(stMeta.label) + '</span>' +
            '</div>' +
            '<div class="cl-detail">' +
              '<div class="cl-job">' + esc(a.latestActivity || a.currentExecution || a.role) + '</div>' +
              '<div class="cl-meta"><span>' + esc(a.ai || '-') + '</span><span>' + (a.durationSec != null ? dur(a.durationSec) : esc(a.slot || '-')) + '</span></div>' +
            '</div>';
        }
      });

      wsInstances.forEach(function (ws, id) {
        if (!nextAgentIds.has(id)) {
          workstationsGroup.remove(ws.root);
          wsInstances.delete(id);
          var oldLbl = document.getElementById('lbl-' + id);
          if (oldLbl) oldLbl.remove();
        }
      });

      // 3. Reconcile 3D Connections
      var nextConnIds = new Set();
      (layout.connections || []).forEach(function (c) {
        nextConnIds.add(c.id);
        createOrUpdateConnection(c);
      });
      connInstances.forEach(function (inst, id) {
        if (!nextConnIds.has(id)) {
          connectionsGroup.remove(inst.line);
          connectionsGroup.remove(inst.packet);
          connectionsGroup.remove(inst.hitMesh);
          connInstances.delete(id);
        }
      });
    }

    // Pointer Orbit / Pan / Close-Up Zoom / Double-Click / Raycasting for Agents & Connections
    var isDragging = false, isPanning = false, dragMoved = false, prevX = 0, prevY = 0, lastHoverCheck = 0;
    var raycaster = new THREE.Raycaster();
    var pointer = new THREE.Vector2();

    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    canvas.addEventListener('pointerdown', function (e) {
      isDragging = true;
      isPanning = (e.button === 2 || e.button === 1 || e.shiftKey);
      dragMoved = false;
      prevX = e.clientX;
      prevY = e.clientY;
      canvas.style.cursor = isPanning ? 'move' : 'grabbing';
      if (canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', function (e) {
      if (isDragging) {
        var dx = e.clientX - prevX, dy = e.clientY - prevY;
        if (Math.abs(dx) + Math.abs(dy) > 3) dragMoved = true;
        prevX = e.clientX; prevY = e.clientY;
        if (isPanning) {
          var panSpeed = Math.max(0.008, camState.radius * 0.0014);
          var sinT = Math.sin(camState.theta), cosT = Math.cos(camState.theta);
          camState.goalTarget.x -= (dx * cosT + dy * sinT) * panSpeed;
          camState.goalTarget.z -= (-dx * sinT + dy * cosT) * panSpeed;
        } else {
          camState.goalTheta -= dx * 0.0065;
          camState.goalPhi = Math.max(0.28, Math.min(1.46, camState.goalPhi - dy * 0.0055));
        }
        return;
      }
      // Throttled 3D Hover Detection so pointing at any character pops up its detail card & 3D spotlight
      var nowMs = Date.now();
      if (nowMs - lastHoverCheck < 55) return;
      lastHoverCheck = nowMs;
      var rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      var targets = [];
      wsInstances.forEach(function (w) { targets.push(w.hitBox); });
      var hits = raycaster.intersectObjects(targets, false);
      var nextHover = hits.length && hits[0].object.userData ? hits[0].object.userData.agentId : null;
      if (nextHover !== hoveredAgentId) {
        if (hoveredAgentId) {
          var prevLbl = document.getElementById('lbl-' + hoveredAgentId);
          if (prevLbl) prevLbl.classList.remove('is-hovered');
        }
        hoveredAgentId = nextHover;
        if (hoveredAgentId) {
          var nextLbl = document.getElementById('lbl-' + hoveredAgentId);
          if (nextLbl) nextLbl.classList.add('is-hovered');
        }
        canvas.style.cursor = hoveredAgentId ? 'pointer' : 'grab';
      }
    });
    canvas.addEventListener('pointerleave', function () {
      if (hoveredAgentId) {
        var prevLbl = document.getElementById('lbl-' + hoveredAgentId);
        if (prevLbl) prevLbl.classList.remove('is-hovered');
        hoveredAgentId = null;
        canvas.style.cursor = 'grab';
      }
    });
    canvas.addEventListener('pointerup', function (e) {
      isDragging = false;
      isPanning = false;
      canvas.style.cursor = hoveredAgentId ? 'pointer' : 'grab';
      if (!dragMoved && e.button === 0) {
        var rect = canvas.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(pointer, camera);
        var targets = [];
        wsInstances.forEach(function (w) { targets.push(w.hitBox); });
        connInstances.forEach(function (c) { targets.push(c.hitMesh); });
        var hits = raycaster.intersectObjects(targets, false);
        if (hits.length) {
          var ud = hits[0].object.userData || {};
          if (ud.hitKind === 'AGENT' && ud.agentId) {
            window.__selectAgent(ud.agentId, true);
          } else if (ud.hitKind === 'CONNECTION' && ud.connId) {
            window.__selectConnection(ud.connId);
          }
        }
      }
    });
    canvas.addEventListener('dblclick', function (e) {
      var rect = canvas.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      var targets = [];
      wsInstances.forEach(function (w) { targets.push(w.hitBox); });
      var hits = raycaster.intersectObjects(targets, false);
      if (hits.length && hits[0].object.userData && hits[0].object.userData.agentId) {
        var aid = hits[0].object.userData.agentId;
        window.__selectAgent(aid, false);
        if (window.__office3D) window.__office3D.focusAgent(aid, true);
      } else {
        camState.goalTarget.set(0, 0.85, 0);
        camState.goalRadius = 22.0;
      }
    });
    canvas.addEventListener('wheel', function (e) {
      e.preventDefault();
      var step = camState.goalRadius < 10 ? e.deltaY * 0.006 : e.deltaY * 0.013;
      camState.goalRadius = Math.max(2.8, Math.min(48.0, camState.goalRadius + step));
    }, { passive: false });

    function resize() {
      var w = wrap.clientWidth || 800, h = wrap.clientHeight || 560;
      if (canvas.width !== w || canvas.height !== h) {
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      }
    }
    window.addEventListener('resize', resize);
    resize();

    var projVec = new THREE.Vector3();
    var clock = new THREE.Clock();

    function animate() {
      requestAnimationFrame(animate);
      if (document.hidden) return; // 16GB RAM & GPU optimization when tab is backgrounded
      resize();

      var t = clock.getElapsedTime();
      var payload = getActivePayload();
      updateTerminalCanvas(t, payload);

      // Animate Datacenter Server Rack Fiber LEDs dynamically
      if (envState && envState.animatedLeds && envState.animatedLeds.length) {
        var blinkPhase = Math.floor(t * 8);
        for (var li = 0; li < envState.animatedLeds.length; li++) {
          var item = envState.animatedLeds[li];
          var val = ((blinkPhase + Math.floor(item.seed * 19)) % 5 === 0);
          item.mat.color.setHex(val ? (item.seed > 0.88 ? 0xef4444 : item.seed > 0.65 ? 0xf59e0b : item.seed > 0.32 ? 0x06b6d4 : 0x10b981) : 0x042f2e);
        }
      }

      camState.theta += (camState.goalTheta - camState.theta) * 0.09;
      camState.phi += (camState.goalPhi - camState.phi) * 0.09;
      camState.radius += (camState.goalRadius - camState.radius) * 0.09;
      camState.target.lerp(camState.goalTarget, 0.09);

      camera.position.x = camState.target.x + camState.radius * Math.sin(camState.phi) * Math.sin(camState.theta);
      camera.position.y = camState.target.y + camState.radius * Math.cos(camState.phi);
      camera.position.z = camState.target.z + camState.radius * Math.sin(camState.phi) * Math.cos(camState.theta);
      camera.lookAt(camState.target);

      var w = wrap.clientWidth, h = wrap.clientHeight;

      // Smoothly lerp Room pads when self-organizing topology changes
      roomMeshes.forEach(function (rm) {
        if (rm.userData && rm.userData.goalPos) {
          rm.position.lerp(rm.userData.goalPos, 0.11);
        }
      });

      var projectedLabels = [];
      var busyStates = ['WORKING', 'PROCESSING', 'DELEGATING', 'WAITING', 'FAILED', 'BLOCKED'];

      // Animate Workstations & Avatars per actual 11-state telemetry
      wsInstances.forEach(function (ws) {
        ws.root.position.lerp(ws.goalPos, 0.12);
        ws.root.rotation.y += (ws.goalRotY - ws.root.rotation.y) * 0.12;
        var p = t + ws.phaseOffset;
        var st = ws.agent.status;
        ws.beacon.rotation.y = t * 1.8;
        if (ws.beaconHalo) ws.beaconHalo.rotation.z = -t * 2.4;

        var isSelOrHover = (selection.kind === 'AGENT' && selection.id === ws.agentId) || (hoveredAgentId === ws.agentId);
        if (ws.selectRing) {
          ws.selectRing.visible = isSelOrHover;
          if (isSelOrHover) ws.selectRing.scale.setScalar(1.0 + Math.sin(t * 5) * 0.04);
        }
        if (ws.auraMesh) {
          ws.auraMesh.visible = isSelOrHover;
        }

        if (st === 'WORKING') {
          // Typing animation
          ws.chairGroup.rotation.y = Math.sin(p * 1.2) * 0.03;
          ws.torsoPivot.rotation.x = 0.22 + Math.sin(p * 4) * 0.025;
          ws.headPivot.rotation.y = Math.sin(p * 2.2) * 0.18;
          ws.leftArm.sPivot.rotation.x = -0.78 + Math.sin(p * 15) * 0.09;
          ws.leftArm.ePivot.rotation.x = -0.82 + Math.cos(p * 15) * 0.14;
          ws.rightArm.sPivot.rotation.x = -0.78 + Math.cos(p * 15) * 0.09;
          ws.rightArm.ePivot.rotation.x = -0.82 + Math.sin(p * 15) * 0.14;
          ws.beacon.position.y = 1.60 + Math.sin(p * 4.5) * 0.06;
        } else if (st === 'PROCESSING') {
          // Deep tool analysis animation
          ws.chairGroup.rotation.y = Math.sin(p * 2.0) * 0.05;
          ws.torsoPivot.rotation.x = 0.26;
          ws.headPivot.rotation.y = Math.sin(p * 3.5) * 0.28;
          ws.leftArm.sPivot.rotation.x = -0.85 + Math.sin(p * 18) * 0.11;
          ws.leftArm.ePivot.rotation.x = -0.78;
          ws.rightArm.sPivot.rotation.x = -1.25 + Math.sin(p * 6) * 0.15;
          ws.rightArm.ePivot.rotation.x = -0.45;
          ws.beacon.position.y = 1.64 + Math.sin(p * 6.5) * 0.08;
        } else if (st === 'DELEGATING') {
          // Communication / dispatch posture
          ws.chairGroup.rotation.y = Math.sin(p * 1.6) * 0.10;
          ws.torsoPivot.rotation.x = 0.10;
          ws.headPivot.rotation.y = Math.sin(p * 2.5) * 0.30;
          ws.leftArm.sPivot.rotation.x = -0.70;
          ws.leftArm.ePivot.rotation.x = -0.80;
          ws.rightArm.sPivot.rotation.x = -1.55 + Math.sin(p * 4) * 0.18;
          ws.rightArm.ePivot.rotation.x = -0.25;
          ws.beacon.position.y = 1.65 + Math.sin(p * 5) * 0.07;
        } else if (st === 'WAITING') {
          // Hand raised waiting for slot / gate
          ws.chairGroup.rotation.y = Math.sin(p * 1.2) * 0.06;
          ws.torsoPivot.rotation.x = 0.04;
          ws.headPivot.rotation.y = Math.sin(p * 1.5) * 0.24;
          ws.leftArm.sPivot.rotation.x = -0.55;
          ws.leftArm.ePivot.rotation.x = -0.75;
          ws.rightArm.sPivot.rotation.x = -2.40 + Math.sin(p * 4.5) * 0.12;
          ws.rightArm.ePivot.rotation.x = -0.30;
          ws.beacon.position.y = 1.62 + Math.abs(Math.sin(p * 3.2)) * 0.09;
        } else if (st === 'FAILED' || st === 'BLOCKED' || st === 'DISCONNECTED') {
          // Warning / halted posture
          ws.torsoPivot.rotation.x = 0.32;
          ws.headPivot.rotation.x = 0.30;
          ws.headPivot.rotation.y = Math.sin(p * 2) * 0.06;
          ws.leftArm.sPivot.rotation.x = -0.35;
          ws.leftArm.ePivot.rotation.x = -0.40;
          ws.rightArm.sPivot.rotation.x = -0.35;
          ws.rightArm.ePivot.rotation.x = -0.40;
          ws.beacon.position.y = 1.58 + Math.sin(p * 9) * 0.05;
        } else {
          // Calm IDLE / COMPLETED / PAUSED / UNKNOWN posture
          ws.chairGroup.rotation.y = Math.sin(p * 0.65) * 0.12;
          ws.torsoPivot.rotation.x = -0.04 + Math.sin(p * 1.5) * 0.02;
          ws.headPivot.rotation.y = Math.sin(p * 0.8) * 0.14;
          ws.leftArm.sPivot.rotation.x = -0.32;
          ws.leftArm.ePivot.rotation.x = -0.82;
          ws.rightArm.sPivot.rotation.x = -0.32;
          ws.rightArm.ePivot.rotation.x = -0.82;
          ws.beacon.position.y = 1.54 + Math.sin(p * 2) * 0.03;
        }

        // Project 3D beacon to 2D coordinates for anti-overlap layout
        var lbl = document.getElementById('lbl-' + ws.agentId);
        if (lbl) {
          ws.beacon.getWorldPosition(projVec);
          projVec.y += 0.24;
          projVec.project(camera);
          if (projVec.z > 1) {
            lbl.style.display = 'none';
          } else {
            var sx = (projVec.x * 0.5 + 0.5) * w;
            var sy = (-projVec.y * 0.5 + 0.5) * h;
            var isSelected = selection.kind === 'AGENT' && selection.id === ws.agentId;
            var isHovered = hoveredAgentId === ws.agentId;
            var isBusy = busyStates.indexOf(st) !== -1;
            var prio = (isSelected || isHovered) ? 3 : isBusy ? 2 : 1;
            projectedLabels.push({
              lbl: lbl,
              sx: sx,
              sy: sy,
              z: projVec.z,
              prio: prio,
              isBusy: isBusy,
              isFocus: isSelected || isHovered,
            });
          }
        }
      });

      // 2D Screen-Space Anti-Overlap De-Cluttering
      projectedLabels.sort(function (a, b) {
        if (b.prio !== a.prio) return b.prio - a.prio;
        return a.z - b.z;
      });
      var placedBoxes = [];
      for (var li = 0; li < projectedLabels.length; li++) {
        var item = projectedLabels[li];
        var boxW = item.isFocus ? 175 : item.isBusy ? 115 : 88;
        var boxH = item.isFocus ? 56 : 24;
        var crowded = false;
        for (var pi = 0; pi < placedBoxes.length; pi++) {
          var pb = placedBoxes[pi];
          var minDx = (boxW + pb.w) * 0.48;
          var minDy = (boxH + pb.h) * 0.52;
          if (Math.abs(item.sx - pb.x) < minDx && Math.abs(item.sy - pb.y) < minDy) {
            crowded = true;
            if (!item.isFocus) {
              // Nudge vertically away from the higher-priority label
              item.sy = item.sy <= pb.y ? (pb.y - minDy - 2) : (pb.y + minDy + 2);
            }
          }
        }
        item.lbl.style.display = 'block';
        item.lbl.classList.toggle('cl-crowded', crowded && !item.isFocus && !item.isBusy);
        item.lbl.style.left = item.sx.toFixed(1) + 'px';
        item.lbl.style.top = item.sy.toFixed(1) + 'px';
        placedBoxes.push({ x: item.sx, y: item.sy, w: crowded && !item.isBusy ? 34 : boxW, h: boxH });
      }

      // Animate packets along 3D workflow/delegation connections
      connInstances.forEach(function (inst) {
        var speed = inst.conn.active ? 0.55 : 0.18;
        var u = (t * speed + inst.offset) % 1;
        inst.curve.getPoint(u, inst.packet.position);
        inst.packet.scale.setScalar(inst.conn.active ? 1.25 : 0.7);
      });

      renderer.render(scene, camera);
    }

    window.__office3D = {
      syncPayload: syncSceneWithPayload,
      setPreset: function (name) {
        if (name === 'iso') {
          camState.goalTheta = 0.68; camState.goalPhi = 0.82; camState.goalRadius = 23.5;
          camState.goalTarget.set(0, 0.85, 0);
        } else if (name === 'front') {
          camState.goalTheta = 0.0; camState.goalPhi = 1.06; camState.goalRadius = 19.5;
          camState.goalTarget.set(0, 0.85, 0);
        } else if (name === 'closeup') {
          var targetId = selection.kind === 'AGENT' ? selection.id : 'orchestrator:bot';
          var ws = wsInstances.get(targetId) || wsInstances.values().next().value;
          if (ws) {
            camState.goalTarget.copy(ws.goalPos);
            camState.goalTarget.y = 0.96;
            camState.goalRadius = 4.8;
            camState.goalPhi = 1.02;
          }
        } else {
          camState.goalTheta = 0.42; camState.goalPhi = 0.76; camState.goalRadius = 26.5;
          camState.goalTarget.set(0, 0.85, 0);
        }
      },
      focusAgent: function (agentId, closeUp) {
        var ws = wsInstances.get(agentId);
        if (!ws) return;
        camState.goalTarget.copy(ws.goalPos);
        camState.goalTarget.y = closeUp ? 0.96 : 0.92;
        camState.goalRadius = closeUp ? 4.8 : 7.8;
        camState.goalPhi = closeUp ? 1.02 : 0.95;
      },
    };

    animate();
  }

  function refreshAllViews() {
    var payload = getActivePayload();
    if (!payload) return;
    renderTopModeBanner(payload);
    renderOperationsDashboard(payload);
    renderWorkflowRibbon(payload);
    renderInspector(payload);
    renderRosterAndConnections(payload);
    renderTimelineAndTelemetry(payload);
    if (window.__office3D) window.__office3D.syncPayload(payload);
  }

  // Global handlers exposed for interactive inspection & navigation
  window.__selectAgent = function (agentId, focus3D) {
    selection = { kind: 'AGENT', id: agentId };
    refreshAllViews();
    if (focus3D !== false && window.__office3D) window.__office3D.focusAgent(agentId);
  };

  window.__selectConnection = function (connId) {
    selection = { kind: 'CONNECTION', id: connId };
    refreshAllViews();
  };

  window.__selectWorkflow = function (workflowId) {
    selection = { kind: 'WORKFLOW', id: workflowId };
    refreshAllViews();
  };

  window.toggleDemoMode = function () {
    if (appMode === 'LIVE') {
      appMode = 'DEMO';
      selection = { kind: 'AGENT', id: 'demo:orchestrator:bot' };
      demoTick = 0;
      if (demoTimer) clearInterval(demoTimer);
      demoTimer = setInterval(function () {
        if (appMode !== 'DEMO') return;
        demoTick++;
        refreshAllViews();
      }, 3000);
    } else {
      appMode = 'LIVE';
      if (demoTimer) { clearInterval(demoTimer); demoTimer = null; }
      selection = { kind: 'AGENT', id: 'orchestrator:bot' };
    }
    refreshAllViews();
  };

  var walkthroughTimer = null;
  var walkthroughIdx = 0;
  window.toggleWalkthrough = function () {
    var btn = document.getElementById('btnWalkthrough');
    if (walkthroughTimer) {
      clearInterval(walkthroughTimer);
      walkthroughTimer = null;
      if (btn) { btn.classList.remove('walk-on'); btn.textContent = '▶ Duyệt Luồng (Focus)'; }
      if (window.__office3D) window.__office3D.setPreset('iso');
      return;
    }
    if (btn) { btn.classList.add('walk-on'); btn.textContent = '⏹ Dừng Duyệt Luồng'; }
    walkthroughIdx = 0;
    function stepWalkthrough() {
      var payload = getActivePayload();
      var wss = (payload && payload.officeLayout && payload.officeLayout.workstations) || [];
      if (!wss.length) return;
      var target = wss[walkthroughIdx % wss.length];
      walkthroughIdx++;
      window.__selectAgent(target.agentId, true);
    }
    stepWalkthrough();
    walkthroughTimer = setInterval(stepWalkthrough, 4000);
  };

  window.setTopologyMode = function (mode) {
    topologyMode = mode || 'swarm';
    ['btnTopoSwarm', 'btnTopoHierarchy', 'btnTopoEcosystem'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.remove('active');
    });
    var map = { swarm: 'btnTopoSwarm', hierarchy: 'btnTopoHierarchy', ecosystem: 'btnTopoEcosystem' };
    var activeBtn = document.getElementById(map[topologyMode]);
    if (activeBtn) activeBtn.classList.add('active');
    refreshAllViews();
  };

  window.cycleLabelMode = function () {
    var order = ['active', 'smart', 'hidden', 'full'];
    var idx = (order.indexOf(labelMode) + 1) % order.length;
    labelMode = order[idx];
    var btn = document.getElementById('btnLabelMode');
    var labels = {
      active: '🎯 Nhãn: Tối giản',
      smart: '🏷️ Nhãn: Tất cả',
      hidden: '👁️ Nhãn: Ẩn',
      full: '📋 Nhãn: Chi tiết',
    };
    if (btn) {
      btn.textContent = labels[labelMode] || labels.active;
      btn.classList.toggle('active', labelMode === 'active');
    }
    var layer = document.getElementById('labelsLayer');
    if (layer) layer.className = 'labels-layer mode-' + labelMode;
  };

  window.setCameraPreset = function (preset) {
    ['btnCamOverview', 'btnCamIso', 'btnCamFront', 'btnCamCloseup'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.classList.remove('active');
    });
    var map = { overview: 'btnCamOverview', iso: 'btnCamIso', front: 'btnCamFront', closeup: 'btnCamCloseup' };
    var activeBtn = document.getElementById(map[preset]);
    if (activeBtn) activeBtn.classList.add('active');
    if (window.__office3D) window.__office3D.setPreset(preset);
  };

  window.toggleStageFullscreen = function () {
    var wrap = document.getElementById('stageWrap');
    if (!wrap) return;
    if (!document.fullscreenElement) {
      if (wrap.requestFullscreen) wrap.requestFullscreen();
    } else {
      if (document.exitFullscreen) document.exitFullscreen();
    }
  };

  window.changeAiProfile = function (profileName) {
    if (!profileName || !window.pacxAct) return;
    window.pacxAct({ action: 'set-ai', profile: profileName });
  };

  window.changeAiOverride = function (val) {
    if (!val || !window.pacxAct) return;
    if (val === 'reset') {
      window.pacxAct({ action: 'set-ai', kind: 'reset', spec: 'reset' });
    } else if (val.indexOf('all:') === 0) {
      var spec = val.slice(4);
      window.pacxAct({ action: 'set-ai', kind: 'all', spec: spec });
    }
  };

  window.changeKindAi = function (kind, spec) {
    if (!kind || !window.pacxAct) return;
    window.pacxAct({ action: 'set-ai', kind: kind, spec: spec });
  };

  window.__updateLiveTelemetry = function (serverState) {
    livePayload = serverState;
    if (appMode === 'LIVE') {
      refreshAllViews();
    }
  };

  // Wire timeline filter controls
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === 'fltProject') { filters.projectId = t.value; refreshAllViews(); }
    else if (t.id === 'fltWorkflow') { filters.workflowId = t.value; refreshAllViews(); }
    else if (t.id === 'fltAgent') { filters.agentId = t.value; refreshAllViews(); }
    else if (t.id === 'fltStatus') { filters.status = t.value; refreshAllViews(); }
    else if (t.id === 'fltSearch') { filters.q = t.value; refreshAllViews(); }
  });

  // Connect live SSE event stream with automatic reconnection + instant fs.watch state_snapshot push
  function connectEventStream() {
    if (!window.EventSource) return;
    try {
      var es = new EventSource('/api/events/stream');
      var ssePill = document.getElementById('sseStatusPill');
      es.addEventListener('connected', function () {
        if (ssePill) { ssePill.className = 'pill ok'; ssePill.textContent = '⚡ Real-Time Watch (ONLINE)'; }
      });
      es.addEventListener('state_snapshot', function (e) {
        if (appMode !== 'LIVE') return;
        try {
          var snap = JSON.parse(e.data);
          window.__updateLiveTelemetry(snap);
          if (window.renderFloor) window.renderFloor(snap);
        } catch (_) {}
      });
      es.addEventListener('telemetry', function (e) {
        if (!livePayload || appMode !== 'LIVE') return;
        try {
          var ev = JSON.parse(e.data);
          var list = livePayload.events || [];
          if (!list.some(function (x) { return x.eventId === ev.eventId; })) {
            livePayload.events = [ev].concat(list).slice(0, 120);
            renderTimelineAndTelemetry(livePayload);
          }
        } catch (_) {}
      });
      es.onerror = function () {
        if (ssePill) { ssePill.className = 'pill warn'; ssePill.textContent = '⚡ Reconnecting SSE...'; }
        es.close();
        setTimeout(connectEventStream, 4000);
      };
    } catch (_) {}
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () {
      initDynamic3DScene();
      connectEventStream();
    });
  } else {
    initDynamic3DScene();
    connectEventStream();
  }
})();
