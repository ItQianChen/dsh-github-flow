// 只给分组路由注入临时工作区。发现器使用真实目录和缓存，执行器不启动 Git、gh 或网络。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { registerActionRoutes } from '../lib/api/routes-actions.js';
import { registerOverviewRoutes } from '../lib/api/routes-overview.js';
import { TtlCache } from '../lib/cache.js';
import { GhExecutor } from '../lib/executor.js';
import { RepoScope } from '../lib/repo-scope.js';
import { RepoDiscovery } from '../lib/repo-discovery.js';

const temp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-panel-scope-')));
try {
  const repo = (...parts) => {
    const dir = path.join(temp, ...parts);
    fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
    return dir;
  };
  const parent = path.join(temp, 'projects');
  const child = repo('projects', '组', '仓库');
  const skipped = repo('projects', 'node_modules', 'ignored');
  const solo = repo('single');
  const outside = repo('projects-other');
  const registered = [parent, solo].map((dir, i) => ({
    id: `ws-${i}`, title: `ws-${i}`, path: dir, sessionIds: [`s${i}`], updatedAt: '', privateField: 'never-return',
  }));
  let rows = registered;
  const executor = new GhExecutor();
  const calls = [];
  executor.resolveWorkspaceCwd = () => { throw new Error('路由不得重新推断最近工作区'); };
  executor.getRepoIdentityFromLocal = () => null;
  executor.getRemoteFingerprint = () => null;
  executor.getLocalGitStatus = async () => null;
  executor.getGitCommitLog = async () => null;
  executor.getRepoMetadata = async () => null;
  executor.checkAuth = async () => ({ installed: true, loggedIn: false });
  for (const method of ['run', 'switchGitBranch', 'setDefaultRepo', 'getGitBranches', 'getGitRecentLog',
    'getGitCommitDetail', 'getCommitDiff', 'getFileDiff', 'getUncommittedFiles', 'getPrDetail', 'getIssueDetail',
    'getRunDetail', 'getRunLogExcerpts']) {
    executor[method] = async (...args) => {
      calls.push([method, ...args]);
      return { ok: true, currentBranch: 'next', target: 'origin' };
    };
  }
  const routes = new Map();
  const deps = {
    bindRoute: ({ path, handler }) => routes.set(path, handler),
    repoScope: new RepoScope(executor, new RepoDiscovery(executor)),
    listWorkspaces: () => {
      if (!rows) throw new Error('internal registry error');
      return rows;
    },
  };
  const cache = new TtlCache(60000);
  const global = new TtlCache(60000);
  registerActionRoutes(deps, executor, cache, global);
  registerOverviewRoutes(deps, executor, cache, global, { getQuickStatus: () => null });

  async function request(name, fields, status) {
    const post = name === 'action' || name === 'branch-switch';
    const pathname = `/api/github/${name}`;
    const req = Object.assign(new EventEmitter(), {
      method: post ? 'POST' : 'GET', headers: { 'content-type': 'application/json' },
      url: post ? pathname : `${pathname}?${new URLSearchParams(fields)}`,
    });
    const res = { setHeader() {}, end(body) { this.json = JSON.parse(body); } };
    const before = calls.length;
    const pending = routes.get(pathname)(req, res);
    if (post) {
      const bytes = Buffer.from(JSON.stringify(fields));
      const split = bytes.indexOf('组') + 1;
      req.emit('data', bytes.subarray(0, split));
      req.emit('data', bytes.subarray(split));
      req.emit('end');
    }
    await pending;
    req.emit('close');
    assert.equal(res.statusCode, status, `${name} ${JSON.stringify(fields)}: ${JSON.stringify(res.json)}`);
    if (status >= 400) assert.equal(calls.length, before, `${name} 拒绝后不得执行`);
    return res.json;
  }

  const chosen = { cwd: parent, relativePath: '组/仓库' };
  const args = { sha: '123abc', file: 'changes.ts', number: 1, repo: 'team/demo', run_id: '7' };
  for (const name of ['branches', 'git-log', 'commit-detail', 'file-diff', 'commit-diff', 'uncommitted-files',
    'pr-detail', 'issue-detail', 'run-detail', 'run-logs']) {
    await request(name, { ...chosen, ...args, sessionId: 's0' }, 200);
    assert.equal(calls.at(-1)[1], child, `${name} 必须在所选子仓库执行`);
    await request(name, { ...args, cwd: outside }, 403);
  }
  for (const name of ['overview', 'local-git-status', 'git-watch', 'local-repos']) {
    await request(name, { cwd: outside }, 403);
    await request(name, { cwd: parent, sessionId: 's1' }, 403);
  }
  assert.equal((await request('overview', { sessionId: 's0', relativePath: chosen.relativePath }, 200)).cwd, child);
  assert.equal((await request('overview', { cwd: parent }, 200)).cwd, parent);
  assert.equal((await request('local-git-status', { cwd: child }, 200)).cwd, child);
  assert.equal((await request('local-repos', { sessionId: 's0' }, 200)).data.repositories.length, 1);
  await request('local-repos', { cwd: child }, 403);
  await request('branches', { cwd: solo }, 200);
  // 旧前端只传容器目录：唯一完整候选仍可自动选中（升级未刷新页面时不至于突然 400）。
  await request('branches', { cwd: parent }, 200);
  assert.equal(calls.at(-1)[1], child, '容器唯一候选时旧客户端自动选中子仓库');
  await request('branches', { cwd: solo, relativePath: 'missing' }, 403);
  await request('branches', { cwd: skipped }, 403);
  await request('branches', { cwd: parent, relativePath: 'node_modules/ignored' }, 403);
  await request('branches', { cwd: outside, relativePath: chosen.relativePath }, 403);
  await request('branches', { cwd: parent, relativePath: '../single' }, 400);
  await request('branches', { cwd: parent, relativePath: '' }, 400);
  await request('branches', { sessionId: 'unknown' }, 403);
  await request('branches', { cwd: '' }, 400);

  const writes = [
    ['branch-switch', { branch: 'next' }], ['action', { action: 'switch_branch', branch: 'next' }],
    ['action', { action: 'set_default_repo', repo: 'origin' }], ['action', { action: 'set_active_repo', remote: 'origin' }],
  ];
  for (const [name, fields] of writes) {
    await request(name, { ...chosen, ...fields }, 200);
    assert.equal(calls.at(-1)[1], child);
    await request(name, { cwd: child, ...fields }, 200);
    assert.equal(calls.at(-1)[1], child);
    await request(name, { cwd: outside, ...fields }, 403);
    await request(name, { cwd: null, ...fields }, 400);
    await request(name, fields, 400);
    deps.readOnly = true;
    await request(name, { ...chosen, ...fields }, 403);
    deps.readOnly = false;
  }
  for (const action of ['get_file_diff', 'get_commit_diff', 'get_uncommitted_files', 'get_pr_detail', 'get_issue_detail']) {
    await request('action', { action, ...args, ...chosen }, 200);
    assert.equal(calls.at(-1)[1], child);
    await request('action', { action, ...args, cwd: outside }, 403);
  }
  for (const action of ['create_pr', 'create_issue']) await request('action', { action, ...chosen }, 400);

  // 已缓存的路径不能延长注册有效期；撤销发生在异步扫描期间也必须拒绝写入。
  const matrix = await request('global-overview', {}, 200);
  assert.equal(matrix.data.workspaceMatrix.length, 2);
  assert.ok(!JSON.stringify(matrix).includes('never-return'));
  await request('overview', chosen, 200);
  rows = [];
  await request('overview', chosen, 403);
  assert.deepEqual((await request('global-overview', {}, 200)).data.workspaceMatrix, []);
  rows = null;
  await request('local-repos', { scope: 'matrix' }, 503);
  await request('branch-switch', { ...chosen, branch: 'next' }, 503);
  await request('issue-detail', args, 200);
  assert.equal(calls.at(-1)[1], undefined, '指定 repo 时纯远端查询无需工作区');
  rows = registered;
  const original = deps.repoScope.resolvePanelRoot.bind(deps.repoScope);
  deps.repoScope.resolvePanelRoot = async (...params) => {
    const hit = await original(...params);
    rows = [];
    return hit;
  };
  await request('branch-switch', { ...chosen, branch: 'next' }, 403);
  deps.repoScope.resolvePanelRoot = original;
  rows = registered;
  fs.renameSync(child, child + '-moved');
  await request('branch-switch', { ...chosen, branch: 'next' }, 403);
  await request('git-log', { cwd: child }, 403);
  console.log('Phase 60: 工作区与候选授权、旧客户端兼容、只读策略及撤销行为通过');
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
