// 通过公开注册器收集当前全部路由。测试不监听端口，不连接真实 DSH、GitHub 或用户配置。
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { registerApiRoutes } from '../lib/api/routes.js';

const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal };
const guest = { ...owner, principal: { kind: 'guest' } };
const expired = { ...owner, signal: AbortSignal.abort() };
const calls = [];
const services = new Map();
const routes = new Map();
const disposers = [];
const webServer = {
  register(route) {
    assert.equal(route.auth, 'required', route.path);
    assert.equal(route.kind, 'exact');
    assert.ok(!routes.has(route.path), `重复注册 ${route.path}`);
    routes.set(route.path, route);
    return () => routes.delete(route.path);
  },
};
services.set('webServer', webServer);
const ctx = {
  get: key => services.get(key),
  effect: setup => disposers.push(setup()),
};
// 不只断言状态码：先执行后拒绝仍然是失败。对所有业务依赖记录调用，避免真的产生副作用。
const business = new Proxy({}, {
  get: (_, name) => () => {
    calls.push(name);
    if (name === 'checkAuth') return { loggedIn: false };
    if (name === 'list') return [];
    throw new Error(`意外进入业务层：${String(name)}`);
  },
});
services.set('workspaceRegistry', business);
function mount(readOnly = false) {
  registerApiRoutes(ctx, business, 1000, business, business, business, undefined, business, business, readOnly);
}
function unload() {
  for (const dispose of disposers.splice(0).reverse()) dispose();
  assert.equal(routes.size, 0);
}
async function request(url, method, peer, options = {}) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(options.body ?? {}))]), {
    url, method, headers: { host: 'localhost', 'content-type': 'application/json', ...options.headers },
  });
  const res = {
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(text) {
      assert.equal(this.body, undefined, '只能响应一次');
      this.body = JSON.parse(text);
    },
  };
  await routes.get(url).handler(req, res, peer);
  assert.ok(res.body, `${method} ${url} 没有收到响应`);
  assert.equal(res.headers['Cache-Control'], 'no-store');
  return res;
}

mount();
assert.equal(routes.size, 32, '路由增减时请复核读写分类');
const postPaths = new Set([
  'action', 'branch-switch', 'refresh', 'upgrade', 'update-settings', 'proxy', 'proxy/probe',
  'audit/records/delete', 'audit/records/clear', 'audit/export', 'audit/settings',
].map(name => `/api/github/${name}`));
for (const url of postPaths) assert.ok(routes.has(url), url);
let admissions = 0;
for (const url of routes.keys()) {
  for (const method of ['GET', 'POST']) {
    const label = `${method} ${url}`;
    services.delete('connection');
    assert.equal((await request(url, method)).statusCode, 503, `缺服务 ${label}`);
    services.set('connection', { admit: () => { admissions++; return { peer: owner }; } });
    assert.equal((await request(url, method, guest)).statusCode, 403, `非 owner ${label}`);
    assert.equal((await request(url, method, expired)).statusCode, 401, `已撤销 ${label}`);
    assert.equal(admissions, 0, '不能对宿主已给出的 Peer 重试另一身份');
    for (const rejection of [401, 403, 503]) {
      services.set('connection', { admit: () => ({ rejection }) });
      assert.equal((await request(url, method)).statusCode, rejection, `旧宿主拒绝 ${label}`);
    }
  }
  // 即使是 owner，也要保留所有 POST 的本地跨站检查，包括审计设置与导出。
  const crossSite = await request(url, 'POST', owner, { headers: { origin: 'https://untrusted.example' } });
  assert.equal(crossSite.statusCode, postPaths.has(url) ? 403 : 405, `跨站检查 ${url}`);
}
const auth = '/api/github/auth';
for (const [result, status] of [[undefined, 503], [{}, 503], [{ rejection: 200 }, 503], [{ peer: guest }, 403], [{ peer: expired }, 401]]) {
  services.set('connection', { admit: () => result });
  assert.equal((await request(auth, 'GET')).statusCode, status);
}
services.set('connection', { admit() { throw new Error('private verifier detail'); } });
const unavailable = await request(auth, 'GET');
assert.equal(unavailable.statusCode, 503);
assert.doesNotMatch(JSON.stringify(unavailable.body), /private verifier detail/);
assert.deepEqual(calls, [], '拒绝时不得调用执行器、工作区、升级器、代理或记录存储');

// 新宿主不需要旧接口；旧宿主只认真实请求交给 admit 后返回的 owner。
services.delete('connection');
assert.equal((await request(auth, 'GET', owner)).statusCode, 200);
let admitted;
services.set('connection', { admit(req) { admitted = req; return { peer: owner }; } });
assert.equal((await request(auth, 'GET')).statusCode, 200);
assert.equal(admitted.url, auth);
assert.deepEqual(calls, ['checkAuth', 'checkAuth']);
calls.length = 0;
for (const action of ['create_pr', 'create_issue']) {
  const res = await request('/api/github/action', 'POST', owner, { body: { action } });
  assert.equal(res.statusCode, 400, `不再提供绕开工具审核的 ${action}`);
}
unload();
mount(true);
assert.equal(routes.size, 32, '重挂无残留路由');
for (const action of ['switch_branch', 'set_default_repo', 'set_active_repo']) {
  const res = await request('/api/github/action', 'POST', owner, { body: { action, repo: 'o/r', branch: 'test' } });
  assert.equal(res.statusCode, 403, `只读模式拒绝 ${action}`);
}
assert.equal((await request('/api/github/branch-switch', 'POST', owner, { body: { branch: 'test' } })).statusCode, 403);
assert.deepEqual(calls, [], '被移除或只读模式禁止的写操作不能触发业务依赖');
unload();
console.log('Phase 60: 全部 32 条路由的宿主准入、11 个 POST 跨站保护、只读策略与重挂通过');

// 同一阶段的端到端边界分三组，后两组也可以直接用 node 单独运行。
await import('./phase60-workspaces.test.mjs');
await import('./phase60-client.test.mjs');
