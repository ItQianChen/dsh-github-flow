// 只验证真实请求函数与仓库选择，不启动浏览器、DSH 或 gh。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { switchPanelBranch } from '../lib/ui/branch-selector.js';
import { setPanelDefaultRepo } from '../lib/ui/repo-selector.js';
import {
  fetchWithRetry, isPanelAccessError, panelHttpError, panelRepoQuery, panelSessionFilePath,
  requestPanelJson, selectedPanelRepo,
} from '../lib/ui/utils.js';

const cwd = 'D:/工作区/demo & test';
const child = { root: `${cwd}/团队/a+b`, relativePath: '团队/a+b' };
const scan = { complete: true, repositories: [child] };
const selected = selectedPanelRepo(scan, null);
assert.equal(selected, child, '完整清单的唯一子仓库应被选中');
assert.equal(selectedPanelRepo({ ...scan, complete: false }, null), undefined);
assert.equal(selectedPanelRepo({ ...scan, complete: false }, child.relativePath), child);
assert.equal(selectedPanelRepo({ complete: true, repositories: [child, { relativePath: 'other' }] }, null), undefined);
const target = { cwd, relativePath: selected.relativePath };
assert.deepEqual(Object.fromEntries(new URLSearchParams(panelRepoQuery(target))), target);
assert.equal(panelRepoQuery({}), '', '纯远程查询不传空 cwd');
assert.equal(panelSessionFilePath('src/a #1.ts', selected.relativePath), '团队/a+b/src/a #1.ts');
assert.equal(panelSessionFilePath('src/a.ts', '.'), 'src/a.ts');
assert.equal(panelSessionFilePath('./src\\a.ts', child.relativePath), '团队/a+b/src/a.ts');

const original = globalThis.fetch;
let calls = [];
function responses(...replies) {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: init?.body && JSON.parse(init.body), redirect: init?.redirect });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    assert.ok(reply, `意外重复请求：${url}`);
    return reply;
  };
}

const switchBranch = () => switchPanelBranch(target, 'feature/one');
const payload = { ...target, branch: 'feature/one' };
try {
  for (const [reply, message] of [
    [new Response('unauthorized', { status: 401 }), /401.*重新连接/],
    [new Response('forbidden', { status: 403 }), /403.*权限/],
    [new Response('authentication unavailable', { status: 503 }), /503.*刷新/],
    [new Response('gateway error', { status: 502 }), /502/],
    [Response.json({ ok: false, error: '分支不存在' }, { status: 404 }), /分支不存在/],
    [Response.json({ ok: false, error: '工作区未注册' }, { status: 403 }), /工作区未注册/],
    [Response.json({ ok: false, message: '请先提交改动' }), /请先提交改动/],
    [new Response('<html>Login</html>'), /核实状态/],
    [new Response('{'), /核实状态/],
    [new TypeError('network failure'), /结果未确认.*刷新/],
  ]) {
    responses(reply);
    await assert.rejects(switchBranch, message);
    assert.deepEqual(calls, [{ url: '/api/github/branch-switch', body: payload, redirect: 'error' }]);
  }

  responses(new Response('not found', { status: 404 }), Response.json({ ok: true, currentBranch: 'one' }));
  assert.equal(await switchBranch(), 'one');
  assert.deepEqual(calls.map(c => c.url), ['/api/github/branch-switch', '/api/github/action']);
  assert.deepEqual(calls[1].body, { action: 'switch_branch', ...payload });
  responses(new Response(null, { status: 404 }), new Response('forbidden', { status: 403 }));
  await assert.rejects(switchBranch, /403/);
  assert.equal(calls.length, 2, '必须展示兼容接口的实际错误，不能再次重放');

  responses(Response.json({ ok: true }));
  await setPanelDefaultRepo(target, 'org/name');
  assert.deepEqual(calls[0].body, { action: 'set_default_repo', repo: 'org/name', ...target });
  responses();
  await assert.rejects(() => switchPanelBranch({}, 'main'), /工作区/);
  assert.equal(calls.length, 0);

  for (const action of ['get_file_diff', 'get_uncommitted_files']) {
    responses(new Response('forbidden', { status: 403 }));
    await assert.rejects(() => requestPanelJson('/mock', { fallback: { action, ...target } }), /403/);
    assert.equal(calls.length, 1);
  }
  responses(new TypeError('disconnected'));
  await assert.rejects(() => fetchWithRetry('/mock', { method: 'POST' }, { baseDelayMs: 0 }), /disconnected/);
  assert.equal(calls.length, 1, '通用退避函数也不能自动重放 POST');
  for (const status of [401, 403, 503]) {
    responses(new Response('denied', { status }));
    const result = await fetchWithRetry('/api/github/overview', {}, { baseDelayMs: 0 });
    assert.equal(result.res.status, status);
    assert.equal(calls.length, 1, '宿主拒绝不进入网络抖动退避');
    assert.equal(isPanelAccessError(status), true);
    assert.doesNotMatch(panelHttpError(status), /离线|代理/);
    responses(new Response('denied', { status }));
    await assert.rejects(() => requestPanelJson('/api/github/local-repos'), { status });
  }
  assert.equal(panelHttpError(403, '只读模式不允许切换分支'), '只读模式不允许切换分支（403）');
} finally {
  globalThis.fetch = original;
}

// 宿主准入拒绝是纯文本；这些高频入口必须走统一请求层，不能再自己解析 JSON。
for (const file of ['pr-modal', 'issue-modal', 'run-modal', 'workspace-panel']) {
  const src = readFileSync(new URL(`../src/ui/${file}.ts`, import.meta.url), 'utf8');
  assert.match(src, /requestPanelJson/, `${file} 使用统一请求入口`);
}
assert.match(readFileSync(new URL('../src/ui/audit-modal.ts', import.meta.url), 'utf8'), /panelHttpError/, 'audit-modal 区分准入拒绝');
console.log('Phase 60 client: 请求回退、授权错误分类与工作区目标验证通过');
