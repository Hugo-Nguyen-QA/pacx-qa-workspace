import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { probeHealth } from '../lib/adapters.js';

test('probeHealth settles for a huge answer, a JSON answer and a closed port', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(200000)); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"running"}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as any).port;
  const big: any = await probeHealth(`http://127.0.0.1:${port}/big`, 2000);
  assert.equal(big.online, true); assert.match(big.error, /64 KB/);
  const ok: any = await probeHealth(`http://127.0.0.1:${port}/h`, 2000);
  assert.equal(ok.json.status, 'running');
  srv.close();
  const down: any = await probeHealth(`http://127.0.0.1:${port}/h`, 1000);
  assert.equal(down.online, false);
});
