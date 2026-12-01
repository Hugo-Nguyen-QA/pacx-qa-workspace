import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadIntegrations,
  saveIntegrations,
  validateIntegrations,
  syncToMcpConfig,
  syncCompassConnections,
  connectAndSavePostman,
  testPostmanConnection,
  maskMongoUri,
} from '../lib/integrations.js';

function makeEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pacx-intg-'));
  const geminiConfigDir = path.join(root, '.gemini', 'config');
  const mcpDir = path.join(geminiConfigDir, 'mcp');
  const compassDir = path.join(root, 'compass', 'Connections');
  const backendEnvFile = path.join(root, 'backend.env');
  fs.mkdirSync(mcpDir, { recursive: true });
  fs.mkdirSync(compassDir, { recursive: true });
  fs.writeFileSync(backendEnvFile, 'MONGODB_TEST_URL=mongodb://sguser:sgpass123@127.0.0.1:27018/pacx-qa-test?authSource=admin\n');
  fs.writeFileSync(path.join(compassDir, 'sg.json'), JSON.stringify({
    connectionInfo: { favorite: { name: 'DB SG' }, connectionOptions: { connectionString: 'mongodb://sguser@10.2.12.2:27017/' } },
  }));
  fs.writeFileSync(path.join(compassDir, 'my.json'), JSON.stringify({
    connectionInfo: { favorite: { name: 'DB MY' }, connectionOptions: { connectionString: 'mongodb://myuser@127.0.0.1:27017/?authSource=admin' } },
  }));
  return {
    home: root,
    geminiConfigDir,
    mcpDir,
    mcpConfigFile: path.join(geminiConfigDir, 'mcp_config.json'),
    settingsFile: path.join(mcpDir, 'integrations.json'),
    secretsFile: path.join(mcpDir, 'mongo-connections.local.json'),
    wrapperScript: path.join(mcpDir, 'mongo-compass-mcp.mjs'),
    compassDir,
    backendEnvFile,
  };
}

test('loadIntegrations discovers Compass + SG env fallback without exposing secrets', () => {
  const opts = makeEnv();
  const data = loadIntegrations(opts);
  assert.equal(data.postman.mode, 'remote-minimal');
  assert.equal(data.postman.hasApiKey, false);

  const sg = data.databases.find((d) => d.id === 'sg');
  const my = data.databases.find((d) => d.id === 'my');
  assert.equal(sg.status.hasPassword, true);
  assert.equal(sg.status.source, 'env');
  assert.ok(!sg.status.maskedUri.includes('sgpass123'), 'password must be masked');
  assert.equal(my.username, 'myuser');
  assert.equal(my.status.hasPassword, false);
  assert.equal(my.ssh.useProxyJump, true);
  assert.equal(my.ssh.localPort, 27019);
});

test('validateIntegrations catches duplicate tunnel ports, bad IDs, and missing API key', () => {
  const errs = validateIntegrations({
    postman: { enabled: true, mode: 'local-apikey', apiKey: '' },
    databases: [
      { id: 'Bad ID', port: 27017, ssh: { enabled: false } },
      { id: 'sg', port: 27017, ssh: { enabled: true, jumpHost: '10.1.30.2', jumpUser: 'u', localPort: 27018 } },
      { id: 'my', port: 27017, ssh: { enabled: true, useProxyJump: true, jumpHost: '10.1.30.2', jumpUser: 'u', targetHost: '', targetUser: '', localPort: 27018 } },
    ],
  });
  const text = errs.join(' | ');
  assert.match(text, /POSTMAN_API_KEY/);
  assert.match(text, /mã DB/);
  assert.match(text, /trùng/);
  assert.match(text, /Target host/);
});

test('saveIntegrations persists secrets separately, preserves existing secrets, and syncs mcp_config.json', () => {
  const opts = makeEnv();
  fs.writeFileSync(opts.mcpConfigFile, JSON.stringify({ mcpServers: { customTool: { url: 'https://example.com/mcp' } } }));

  const first: any = loadIntegrations(opts);
  first.postman.mode = 'remote-apikey';
  first.postman.apiKey = 'PMAK-secret-12345678';
  const my = first.databases.find((d) => d.id === 'my');
  my.password = 'my-secret-pw';
  my.readOnly = false;

  const res1: any = saveIntegrations(first, opts);
  assert.equal(res1.ok, true);
  assert.equal(res1.integrations.postman.hasApiKey, true);
  assert.equal(res1.integrations.postman.apiKeyMasked, 'PMAK...5678');
  assert.equal(res1.integrations.databases.find((d) => d.id === 'my').status.hasPassword, true);

  // Settings file must NOT contain secrets
  const settingsRaw = fs.readFileSync(opts.settingsFile, 'utf8');
  assert.ok(!settingsRaw.includes('PMAK-secret-12345678') && !settingsRaw.includes('my-secret-pw'));

  // mcp_config.json preserves unrelated customTool and writes postman + mongodb-*
  const mcp = JSON.parse(fs.readFileSync(opts.mcpConfigFile, 'utf8'));
  assert.ok(mcp.mcpServers.customTool);
  assert.equal(mcp.mcpServers.postman.headers.Authorization, 'Bearer PMAK-secret-12345678');
  assert.ok(!mcp.mcpServers['mongodb-my'].args.includes('--readOnly'));
  assert.ok(mcp.mcpServers['mongodb-sg'].args.includes('--readOnly'));

  // Saving again with blank password/apiKey preserves existing secrets
  const second: any = loadIntegrations(opts);
  second.postman.apiKey = '';
  second.databases.find((d) => d.id === 'my').password = '';
  const res2: any = saveIntegrations(second, opts);
  assert.equal(res2.ok, true);
  assert.equal(res2.integrations.postman.hasApiKey, true);
  assert.equal(res2.integrations.databases.find((d) => d.id === 'my').status.hasPassword, true);

  // Clearing API key + switching to remote-full updates mcp_config.json
  const third: any = loadIntegrations(opts);
  third.postman.mode = 'remote-full';
  third.postman.clearApiKey = true;
  const res3: any = saveIntegrations(third, opts);
  assert.equal(res3.ok, true);
  assert.equal(res3.integrations.postman.hasApiKey, false);
  const mcp3 = JSON.parse(fs.readFileSync(opts.mcpConfigFile, 'utf8'));
  assert.equal(mcp3.mcpServers.postman.url, 'https://mcp.postman.com/mcp');
  assert.equal(mcp3.mcpServers.postman.headers, undefined);
});

test('syncToMcpConfig supports local-apikey and removes disabled servers', () => {
  const opts = makeEnv();
  const cfg: any = loadIntegrations(opts);
  cfg.postman.mode = 'local-apikey';
  cfg.postman.apiKey = 'PMAK-local-9999';
  cfg.databases.find((d) => d.id === 'th').enabled = false;
  saveIntegrations(cfg, opts);

  const synced = syncToMcpConfig(opts);
  assert.ok(synced.serverKeys.includes('postman'));
  assert.ok(synced.serverKeys.includes('mongodb-sg'));
  assert.ok(!synced.serverKeys.includes('mongodb-th'));
  const mcp = JSON.parse(fs.readFileSync(opts.mcpConfigFile, 'utf8'));
  assert.equal(mcp.mcpServers.postman.command, 'npx');
  assert.equal(mcp.mcpServers.postman.env.POSTMAN_API_KEY, 'PMAK-local-9999');
  assert.equal(maskMongoUri('mongodb://u:secret@127.0.0.1:27017/db'), 'mongodb://u:***@127.0.0.1:27017/db');
});

test('saveIntegrations encodes special characters and overrides authSource without corruption', () => {
  const opts = makeEnv();
  const cfg: any = loadIntegrations(opts);
  const my = cfg.databases.find((d) => d.id === 'my');
  my.username = 'my@user';
  my.authSource = 'pacx_th';
  my.password = 'p@ss#1!%20%AF';
  const saved: any = saveIntegrations(cfg, opts);
  assert.equal(saved.ok, true);
  const myAfter = saved.integrations.databases.find((d) => d.id === 'my');
  assert.equal(myAfter.status.hasPassword, true);
  assert.match(myAfter.status.maskedUri, /authSource=pacx_th/);
  assert.ok(!myAfter.status.maskedUri.includes('p@ss'));

  const sec = JSON.parse(fs.readFileSync(opts.secretsFile, 'utf8'));
  assert.equal(sec.my.password, 'p@ss#1!%20%AF');
});

test('connectAndSavePostman discovers ~/.postman/postmanrc key, verifies API, and persists workspace config without leaking key', async () => {
  const opts = makeEnv();
  const postmanDir = path.join(opts.home, '.postman');
  fs.mkdirSync(postmanDir, { recursive: true });
  fs.writeFileSync(path.join(postmanDir, 'postmanrc'), JSON.stringify({
    login: { _profiles: { '0': { postmanApiKey: 'PMAK-cli-test-key-4321', username: 'qa-bot', teamId: '99' } } },
  }));

  const prevFetch = globalThis.fetch;
  globalThis.fetch = (async (url: any) => {
    const u = String(url);
    if (u.endsWith('/me')) {
      return new Response(JSON.stringify({ user: { username: 'qa-bot', teamName: 'QA Team' } }), { status: 200 });
    }
    if (u.endsWith('/workspaces')) {
      return new Response(JSON.stringify({ workspaces: [{ id: 'ws-my-1', name: 'My Workspace', type: 'team' }] }), { status: 200 });
    }
    throw new Error(`unexpected fetch: ${u}`);
  }) as any;

  try {
    const loaded: any = loadIntegrations(opts);
    assert.equal(loaded.postman.cliConnected, true);
    assert.equal(loaded.postman.cliUsername, 'qa-bot');
    assert.equal(loaded.postman.hasApiKey, true);
    assert.equal(loaded.postman.apiKeySource, 'postman-cli');

    const res: any = await connectAndSavePostman(opts);
    assert.equal(res.ok, true);
    assert.equal(res.integrations.postman.mode, 'remote-apikey');
    assert.equal(res.integrations.postman.accountUser, 'qa-bot');
    assert.equal(res.integrations.postman.teamName, 'QA Team');
    assert.equal(res.integrations.postman.workspaceId, 'ws-my-1');
    assert.equal(res.integrations.postman.workspaceName, 'My Workspace');
    assert.equal(res.integrations.postman.apiKeySource, 'saved');

    const settingsRaw = fs.readFileSync(opts.settingsFile, 'utf8');
    assert.ok(!settingsRaw.includes('PMAK-cli-test-key-4321'), 'API key must stay out of integrations.json');

    const mcp = JSON.parse(fs.readFileSync(opts.mcpConfigFile, 'utf8'));
    assert.equal(mcp.mcpServers.postman.headers.Authorization, 'Bearer PMAK-cli-test-key-4321');

    const probed: any = await testPostmanConnection(opts);
    assert.equal(probed.ok, true);
    assert.equal(probed.user, 'qa-bot');
    assert.equal(probed.workspaces.length, 1);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test('syncCompassConnections updates Compass URIs to local tunnel ports, removes sshTunnel, backs up outside Connections/, and preserves encrypted secrets', () => {
  const opts = makeEnv();
  const sgFile = path.join(opts.compassDir, 'sg.json');
  const myFile = path.join(opts.compassDir, 'my.json');
  fs.writeFileSync(sgFile, JSON.stringify({
    _id: 'sg-id',
    version: 1,
    connectionSecrets: 'DPAPI-ENCRYPTED-SG',
    connectionInfo: {
      id: 'sg-id',
      favorite: { name: 'DB SG' },
      connectionOptions: {
        connectionString: 'mongodb://sguser@10.2.12.2:27017/',
        sshTunnel: { host: '10.1.30.2', port: '23356', username: 'heysheep01', identityKeyFile: 'S:\\Doc_JOB\\ethanhskey2' },
      },
    },
  }));
  fs.writeFileSync(myFile, JSON.stringify({
    _id: 'my-id',
    version: 1,
    connectionSecrets: 'DPAPI-ENCRYPTED-MY',
    connectionInfo: {
      id: 'my-id',
      favorite: { name: 'DB MY' },
      connectionOptions: {
        connectionString: 'mongodb://myuser@127.0.0.1:27017/?authSource=admin',
      },
    },
  }));

  const before: any = loadIntegrations(opts);
  assert.equal(before.databases.find((d) => d.id === 'sg').status.compassNeedsSync, true);
  assert.equal(before.databases.find((d) => d.id === 'my').status.compassNeedsSync, true);

  const syncRes: any = syncCompassConnections(opts);
  assert.equal(syncRes.ok, true);
  assert.ok(syncRes.backupDir && fs.existsSync(syncRes.backupDir));
  assert.ok(path.relative(opts.compassDir, syncRes.backupDir).startsWith('..'), 'backup must live outside Connections dir');

  const sgAfter = JSON.parse(fs.readFileSync(sgFile, 'utf8'));
  const myAfter = JSON.parse(fs.readFileSync(myFile, 'utf8'));
  assert.equal(sgAfter.connectionSecrets, 'DPAPI-ENCRYPTED-SG');
  assert.equal(myAfter.connectionSecrets, 'DPAPI-ENCRYPTED-MY');
  assert.equal(sgAfter.connectionInfo.connectionOptions.sshTunnel, undefined);
  assert.equal(new URL(sgAfter.connectionInfo.connectionOptions.connectionString).host, '127.0.0.1:27018');
  assert.equal(new URL(myAfter.connectionInfo.connectionOptions.connectionString).host, '127.0.0.1:27019');

  const after: any = loadIntegrations(opts);
  assert.equal(after.databases.find((d) => d.id === 'sg').status.compassNeedsSync, false);
  assert.equal(after.databases.find((d) => d.id === 'my').status.compassNeedsSync, false);
});
