import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate3DOrganization } from '../lib/workflow-engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function roomBounds(room, margin = 0) {
  const [cx, , cz] = room.center;
  const [w, d] = room.size;
  return {
    minX: cx - w / 2 - margin,
    maxX: cx + w / 2 + margin,
    minZ: cz - d / 2 - margin,
    maxZ: cz + d / 2 + margin,
  };
}

function assertNoRoomOverlap(rooms, label, minGap = 1.8) {
  for (let i = 0; i < rooms.length; i++) {
    const a = rooms[i];
    const ba = roomBounds(a, minGap / 2);
    for (let j = i + 1; j < rooms.length; j++) {
      const b = rooms[j];
      const bb = roomBounds(b, minGap / 2);
      const overlapX = Math.min(ba.maxX, bb.maxX) - Math.max(ba.minX, bb.minX);
      const overlapZ = Math.min(ba.maxZ, bb.maxZ) - Math.max(ba.minZ, bb.minZ);
      assert.ok(
        overlapX <= 0 || overlapZ <= 0,
        `${label}: room "${a.id}" (${JSON.stringify(a.center)}, size=${JSON.stringify(a.size)}) overlaps "${b.id}" (${JSON.stringify(b.center)}, size=${JSON.stringify(b.size)}) by (${overlapX.toFixed(2)}, ${overlapZ.toFixed(2)}) with gap ${minGap}`,
      );
    }
    for (const ws of a.workstations || []) {
      const [wx, , wz] = ws.pos;
      const own = roomBounds(a, 0);
      assert.ok(
        wx >= own.minX && wx <= own.maxX && wz >= own.minZ && wz <= own.maxZ,
        `${label}: desk ${ws.agentId} at (${wx}, ${wz}) escapes room "${a.id}" bounds ${JSON.stringify(own)}`,
      );
    }
  }
}

function makeHeavyRegistry() {
  const activeAgents: any[] = [];
  const add = (n, base) => {
    for (let i = 0; i < n; i++) {
      activeAgents.push({
        id: `${base.deptId}:${base.roleKey}:${i}`,
        name: `${base.roleKey}-${i}`,
        status: base.status || 'IDLE',
        type: base.type || 'SPECIALIST_TEMPLATE',
        roleKey: `${base.roleKey}_${i}`,
        deptId: base.deptId,
        deptName: base.deptName,
        projectId: base.projectId || 'pacx-qa-workspace',
        color: base.color || '#64748b',
      });
    }
  };

  add(3, { deptId: 'command-core', deptName: 'COMMAND & ORCHESTRATION', type: 'ORCHESTRATOR', roleKey: 'core', status: 'WAITING' });
  add(17, { deptId: 'task-room:353', deptName: '#353 · SG', type: 'SUBAGENT', roleKey: 't353', status: 'FAILED' });
  add(1, { deptId: 'task-room:354', deptName: '#354 · SG MY TH PH', type: 'SUBAGENT', roleKey: 't354', status: 'WORKING' });
  add(1, { deptId: 'task-room:2', deptName: '#2 · SG', type: 'SUBAGENT', roleKey: 't2', status: 'FAILED' });
  add(3, { deptId: 'companion-services', deptName: 'COMPANION SERVICES', type: 'COMPANION_BOT', roleKey: 'comp', projectId: 'pacx-auth-bot', status: 'IDLE' });
  add(1, { deptId: 'audit-defect', deptName: 'DEFECT & RELEASE AUDIT', roleKey: 'audit' });
  add(2, { deptId: 'intake-planning', deptName: 'INTAKE & TRIAGE ZONE', roleKey: 'intake' });
  add(4, { deptId: 'knowledge-scribe', deptName: 'SHEET, DOCS & STATE', roleKey: 'docs' });
  add(4, { deptId: 'quality-review', deptName: 'INDEPENDENT REVIEW', roleKey: 'rev', projectId: 'pacx-rulebook' });
  add(9, { deptId: 'staging-execution', deptName: 'STAGING EXECUTION ARENA', roleKey: 'exec' });
  add(1, { deptId: 'testcase-design', deptName: 'TEST ARCHITECTURE STUDIO', roleKey: 'tc' });

  return { activeAgents };
}

test('all 3 topologies place heavy rooms with #353-scale workloads with zero AABB overlap and >=1.8m clearance', () => {
  const org = generate3DOrganization({ agentRegistry: makeHeavyRegistry(), workflows: { connections: [] }, connections: [] });
  for (const [name, topo] of Object.entries(org.topologies)) {
    assertNoRoomOverlap(topo.rooms, `heavy/${name}`, 1.8);
  }
});

test('multiple huge rooms across all tiers (including multiple CORE and 30-agent rooms) never overlap', () => {
  const activeAgents: any[] = [];
  for (let i = 0; i < 24; i++) {
    activeAgents.push({ id: `c1:${i}`, name: `Core1-${i}`, status: 'WORKING', type: 'ORCHESTRATOR', roleKey: `c1_${i}`, deptId: 'command-core', deptName: 'COMMAND A' });
  }
  for (let r = 1; r <= 5; r++) {
    for (let i = 0; i < 25; i++) {
      activeAgents.push({ id: `t${r}:${i}`, name: `T${r}-${i}`, status: r <= 3 ? 'PROCESSING' : 'IDLE', type: 'SUBAGENT', roleKey: `r${r}_${i}`, deptId: `task-room:${100 + r}`, deptName: `Task ${100 + r}` });
    }
  }
  const org = generate3DOrganization({ agentRegistry: { activeAgents }, workflows: { connections: [] }, connections: [] });
  for (const [name, topo] of Object.entries(org.topologies)) {
    assertNoRoomOverlap(topo.rooms, `stress/${name}`, 1.8);
  }
});

test('office3d companion wing spacing keeps aisles and wall clearance from clipping wing banners', () => {
  const src = fs.readFileSync(path.resolve(__dirname, '../lib/web-src/office3d.ts'), 'utf8');
  const wingMatch = src.match(/const WING_W = ([\d.]+),\s*ZONE_D = ([\d.]+)/);
  assert.ok(wingMatch, 'WING_W and ZONE_D constants must exist');
  const wingW = Number(wingMatch[1]);
  assert.ok(wingW >= 8.2, `Expected WING_W >= 8.2 to keep clean aisle between companion wings, got ${wingW}`);
  assert.ok(/zoneOrigin = \{ x: maxX \+ [56], z: minZ \+ 4\.?\d* \}/.test(src) || /origin\.z - 4\.[3456]/.test(src),
    'Wing header banner must sit with clearance ahead of companion zone props and behind back-wall shelves');
  assert.match(src, /polygonOffset:\s*true[\s\S]{0,120}polygonOffsetFactor:\s*-2 \* layer/,
    'floorTile must enable GPU polygonOffset to prevent z-fighting with floor slab');
  assert.match(src, /polygonOffsetFactor:\s*-8/,
    'wing header sign must apply polygonOffset above wing strip');
});
