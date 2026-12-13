// test/phase58-dsh-audit-fixes.test.mjs
//
// DSH 0.3.0-rc.1 / Cordis 4.2.0 规范审计全量回归测试：
// 覆盖 14 项审计发现的修复契约，避免后续迭代重新引入回归。

import { readFileSync, readdirSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');

let passed = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) {
    passed++;
    console.log(`✅ PASS: ${name}`);
  } else {
    failed++;
    console.error(`❌ FAIL: ${name}${extra !== undefined ? '  → ' + extra : ''}`);
  }
}

const importLib = (rel) => import(pathToFileURL(path.join(ROOT, 'lib', rel)).href);

const { resolveDshHome, resolvePluginDataDir } = await importLib('dsh-home.js');
const { workspaceJsonPath, findWorkspacePathBySession, findMostRecentWorkspacePath, resetWorkspaceCache } = await importLib('workspace.js');
const { loadUpdateSettings, saveUpdateSettings } = await importLib('update-settings.js');
const { runWithAbortSignal, currentAbortSignal, isAbortError, throwIfAborted, ToolArgsError } = await importLib('abort-context.js');
const { spawnWithStdin } = await importLib('executor/process-utils.js');
const { GhExecutor } = await importLib('executor.js');
const { createApprovalGate } = await importLib('approval-gate.js');
const { createTargetInfoResolver } = await importLib('target-title.js');
const { applyTier, isConcurrencySafeCall } = await importLib('tool-tiers.js');
const { wrapWithGate } = await importLib('destructive.js');
const { registerGhCommand } = await importLib('commands/gh.js');
const { registerApiRoutes } = await importLib('api/routes.js');
const mainMod = await importLib('main.js');
const { injectStyles } = await importLib('ui/styles.js');

/* ===================================================================== */
console.log('\n--- 1. DSH_HOME 单一事实源与工作区缓存键隔离 ---');
/* ===================================================================== */
{
  const prevHome = process.env.DSH_HOME;
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'dsh-gh-phase58-'));
  const homeA = path.join(tmpRoot, 'home-a');
  const homeB = path.join(tmpRoot, 'home-b');
  const wsA = path.join(tmpRoot, 'repo-a');
  const wsB = path.join(tmpRoot, 'repo-b');
  try {
    mkdirSync(path.join(homeA, 'storages'), { recursive: true });
    mkdirSync(path.join(homeB, 'storages'), { recursive: true });
    mkdirSync(wsA, { recursive: true });
    mkdirSync(wsB, { recursive: true });

    writeFileSync(
      path.join(homeA, 'storages', 'workspace.json'),
      JSON.stringify({
        tables: {
          workspaces: {
            wsA: { title: 'Repo A', path: wsA, sessionIds: ['sess-1'], updatedAt: '2026-01-01T00:00:00.000Z' },
          },
        },
      }),
      'utf8'
    );
    writeFileSync(
      path.join(homeB, 'storages', 'workspace.json'),
      JSON.stringify({
        tables: {
          workspaces: {
            wsB: { title: 'Repo B', path: wsB, sessionIds: ['sess-1'], updatedAt: '2026-01-02T00:00:00.000Z' },
          },
        },
      }),
      'utf8'
    );

    resetWorkspaceCache();
    process.env.DSH_HOME = homeA;
    ok(resolveDshHome() === path.resolve(homeA), 'resolveDshHome() 遵循环境变量 DSH_HOME');
    ok(
      resolvePluginDataDir() === path.join(path.resolve(homeA), 'data', 'dsh-github-flow'),
      'resolvePluginDataDir() 落在 $DSH_HOME/data/dsh-github-flow'
    );
    ok(
      workspaceJsonPath() === path.join(path.resolve(homeA), 'storages', 'workspace.json'),
      'workspaceJsonPath() 落在 $DSH_HOME/storages/workspace.json'
    );
    ok(findWorkspacePathBySession('sess-1') === wsA, 'DSH_HOME=homeA 时解析到 repo-a');

    // 紧接着切换 DSH_HOME（不手动清缓存），缓存不得复用 homeA 的旧结果
    process.env.DSH_HOME = homeB;
    ok(findWorkspacePathBySession('sess-1') === wsB, '切换 DSH_HOME=homeB 后缓存按路径失效并解析到 repo-b');
    ok(findMostRecentWorkspacePath() === wsB, 'findMostRecentWorkspacePath() 同步跟随新 DSH_HOME');

    // update-settings 持久化也落在 $DSH_HOME 下
    process.env.DSH_HOME = homeA;
    ok(saveUpdateSettings('mirror').ok === true, 'saveUpdateSettings 在自定义 DSH_HOME 下写入成功');
    ok(
      existsSync(path.join(homeA, 'data', 'dsh-github-flow', 'update-settings.json')),
      'update-settings.json 落在自定义 DSH_HOME 而非硬编码 ~/.dsh'
    );
    ok(loadUpdateSettings() === 'mirror', 'loadUpdateSettings 从自定义 DSH_HOME 读回 mirror');

    // 静态守卫：所有主路径模块不再硬编码 join(homedir(), '.dsh')
    const checkedFiles = [
      'src/workspace.ts',
      'src/update-settings.ts',
      'src/updater.ts',
      'src/upgrade-manager.ts',
      'src/proxy.ts',
      'src/audit.ts',
      'src/tools/image-utils.ts',
      'src/tools/run.ts',
    ];
    for (const rel of checkedFiles) {
      const code = readFileSync(path.join(ROOT, rel), 'utf8');
      ok(!/join\([^)]*homedir\(\)\s*,\s*['"]\.dsh['"]/.test(code), `${rel} 不再硬编码 ~/.dsh`);
    }
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevHome;
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

/* ===================================================================== */
console.log('\n--- 2. exec.signal 全链路取消传播（AbortError 契约）---');
/* ===================================================================== */
{
  // 2.1 AsyncLocalStorage 隔离与 throwIfAborted
  const ac = new AbortController();
  let seenInside = null;
  runWithAbortSignal(ac.signal, () => {
    seenInside = currentAbortSignal();
  });
  ok(seenInside === ac.signal, 'runWithAbortSignal 在作用域内暴露当前 AbortSignal');
  ok(currentAbortSignal() === undefined, '退出作用域后 AbortSignal 自动清空');

  const preAborted = new AbortController();
  preAborted.abort(Object.assign(new Error('user cancelled'), { name: 'AbortError' }));
  let abortedThrown = null;
  try {
    throwIfAborted(preAborted.signal);
  } catch (err) {
    abortedThrown = err;
  }
  ok(isAbortError(abortedThrown), 'throwIfAborted 抛出规范 AbortError');

  // 2.2 wrapWithGate：exec.signal 已中止时立即抛出 AbortError，且不触发工具本体
  let innerCalled = 0;
  const wrapped = wrapWithGate({
    name: 'github_pr',
    description: 'test',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['list', 'merge'] } } },
    output: { schema: { type: 'object' }, render: () => '' },
    execute: async () => {
      innerCalled++;
      return { ok: true };
    },
  });
  let gateErr = null;
  try {
    await wrapped.execute({ action: 'list' }, { signal: preAborted.signal });
  } catch (err) {
    gateErr = err;
  }
  ok(isAbortError(gateErr) && innerCalled === 0, 'wrapWithGate 在 exec.signal 已中止时立即抛 AbortError 且零副作用');

  // 2.3 GhExecutor.run()：无论是显式 options.signal 还是 ALS 继承信号，都立即中止不 spawn
  const exec = new GhExecutor({ ghPath: 'nonexistent-gh-binary-phase58', checkUpdate: false });
  let runErr1 = null;
  try {
    await exec.run(['--version'], { signal: preAborted.signal });
  } catch (err) {
    runErr1 = err;
  }
  ok(isAbortError(runErr1), 'GhExecutor.run 收到已中止 options.signal 时立即抛出 AbortError');

  let runErr2 = null;
  try {
    await runWithAbortSignal(preAborted.signal, () => exec.run(['--version']));
  } catch (err) {
    runErr2 = err;
  }
  ok(isAbortError(runErr2), 'GhExecutor.run 自动继承 AsyncLocalStorage 中的 AbortSignal 并抛出 AbortError');

  // 2.4 spawnWithStdin：运行中的子进程响应 AbortSignal 在短时间内中止
  const liveAc = new AbortController();
  const t0 = Date.now();
  setTimeout(() => liveAc.abort(), 30);
  let spawnErr = null;
  try {
    await spawnWithStdin(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
      timeout: 10_000,
      env: process.env,
      stdin: 'hello',
      signal: liveAc.signal,
    });
  } catch (err) {
    spawnErr = err;
  }
  const elapsed = Date.now() - t0;
  ok(isAbortError(spawnErr), 'spawnWithStdin 被 AbortSignal 取消时抛出 AbortError', spawnErr?.name || spawnErr?.message);
  ok(elapsed < 4000, 'spawnWithStdin 取消响应迅速未等到超时', `${elapsed}ms`);

  // 2.5 approval-gate 与 target-title：已中止时短路 cancel 且零网络/弹窗副作用
  let fetcherCalled = 0;
  let receivedSignal = null;
  const resolveTarget = createTargetInfoResolver({
    fetchTarget: async (_kind, _num, _scope, signal) => {
      fetcherCalled++;
      receivedSignal = signal;
      return { title: 'Test PR' };
    },
  });
  const abortedTarget = await resolveTarget({
    name: 'github_pr',
    arguments: { pr_number: 12 },
    signal: preAborted.signal,
  });
  ok(fetcherCalled === 0 && abortedTarget === undefined, 'resolveTarget 在 signal 已中止时不触发 fetcher');

  const normalAc = new AbortController();
  await resolveTarget({
    name: 'github_pr',
    arguments: { pr_number: 12 },
    signal: normalAc.signal,
  });
  ok(fetcherCalled === 1 && receivedSignal === normalAc.signal, 'resolveTarget 将 exec.signal 作为第 4 参数透传给 fetcher');

  let approvalCalled = 0;
  let nextCalled = 0;
  const gate = createApprovalGate({
    getMode: () => 'all-writes',
    getApproval: () => ({
      request: async () => {
        approvalCalled++;
        return { decision: 'allowed-once' };
      },
    }),
    resolveTarget: async () => {
      fetcherCalled++;
      return { title: 'Should not run' };
    },
    recordDecision: () => {},
    warn: () => {},
  });
  const gateRes = await gate(
    { name: 'github_pr', callId: 'c-abort', arguments: { action: 'merge', pr_number: 1 }, signal: preAborted.signal },
    async () => {
      nextCalled++;
      return { kind: 'allow' };
    }
  );
  ok(
    gateRes?.kind === 'cancel' && approvalCalled === 0 && nextCalled === 0,
    'approvalGate 在 exec.signal 已中止时直接返回 cancel 且不请求审批或转发 next',
    JSON.stringify(gateRes)
  );
}

/* ===================================================================== */
console.log('\n--- 3. isConcurrencySafe 并发分级与 ToolArgsError 参数守卫 ---');
/* ===================================================================== */
{
  const { Context } = await import('@deepseek-ai/cordis');
  const tools = [];
  const root = new Context();
  root.provide('tools', {
    register: (def) => {
      tools.push(def);
      return () => {};
    },
  });
  const fiber = root.plugin(mainMod, { checkUpdate: false });
  await new Promise((r) => setTimeout(r, 60));

  ok(tools.length === 19, '主插件完整注册 19 个工具', tools.length);
  const allHaveConcurrency = tools.every((t) => typeof t.isConcurrencySafe === 'function');
  ok(allHaveConcurrency, '全部 19 个工具均声明了 isConcurrencySafe(args) 方法');

  const byName = new Map(tools.map((t) => [t.name, t]));
  ok(byName.get('github_status').isConcurrencySafe({}) === true, '纯只读工具 github_status 可并发');
  ok(byName.get('github_help').isConcurrencySafe({ topic: 'pr' }) === true, '纯只读工具 github_help 可并发');
  ok(byName.get('github_ruleset').isConcurrencySafe({ action: 'list' }) === true, '纯只读工具 github_ruleset 可并发');
  ok(byName.get('github_pr').isConcurrencySafe({ action: 'list' }) === true, 'github_pr list 可并发');
  ok(byName.get('github_pr').isConcurrencySafe({ action: 'view', pr_number: 1 }) === true, 'github_pr view 可并发');
  ok(byName.get('github_pr').isConcurrencySafe({ action: 'merge', pr_number: 1 }) === false, 'github_pr merge 禁止并发');
  ok(byName.get('github_pr').isConcurrencySafe({ action: 'view_images', pr_number: 1 }) === false, 'github_pr view_images 落盘图片禁止并发');
  ok(byName.get('github_issue').isConcurrencySafe({ action: 'list' }) === true, 'github_issue list 可并发');
  ok(byName.get('github_issue').isConcurrencySafe({ action: 'close', issue_number: 1 }) === false, 'github_issue close 禁止并发');
  ok(byName.get('github_api').isConcurrencySafe({ endpoint: 'user' }) === false, 'github_api 始终禁止并发');
  ok(byName.get('github_task').isConcurrencySafe({ action: 'diagnose_ci' }) === true, 'github_task diagnose_ci 可并发');
  ok(byName.get('github_task').isConcurrencySafe({ action: 'prepare_release' }) === true, 'github_task prepare_release 可并发');
  ok(byName.get('github_task').isConcurrencySafe({ action: 'review_pr', write: false }) === true, 'github_task review_pr 只读模式可并发');
  ok(byName.get('github_task').isConcurrencySafe({ action: 'review_pr', write: true }) === false, 'github_task review_pr 写回模式禁止并发');
  ok(isConcurrencySafeCall('github_pr', null) === false, '非对象入参保守返回 false');
  ok(isConcurrencySafeCall('github_pr', { action: 123 }) === false, '非字符串 action 保守返回 false');

  // 运行时入参自检：非对象或非字符串 action 必须抛 ToolArgsError(INVALID_ARGS)
  for (const badArgs of [null, [], 'str', { action: 42 }]) {
    let err = null;
    try {
      await byName.get('github_pr').execute(badArgs);
    } catch (e) {
      err = e;
    }
    ok(
      err instanceof ToolArgsError && err.name === 'ToolArgsError' && err.code === 'INVALID_ARGS',
      `github_pr 拒绝非法入参 ${JSON.stringify(badArgs)} 并抛出 ToolArgsError`,
      err?.name + ':' + err?.code
    );
  }

  // read_only 模式拦截写 action 也抛出 ToolArgsError
  const { kept: roTools } = applyTier([byName.get('github_pr')], { read_only: true });
  let roErr = null;
  try {
    await roTools[0].execute({ action: 'merge', pr_number: 1 });
  } catch (e) {
    roErr = e;
  }
  ok(
    roErr instanceof ToolArgsError && roErr.code === 'INVALID_ARGS',
    'read_only 运行时写操作拦截抛出 ToolArgsError(INVALID_ARGS)',
    roErr?.name + ':' + roErr?.code
  );

  await fiber.dispose?.();
}

/* ===================================================================== */
console.log('\n--- 4. ConfigSchema 描述完整性与异步生命周期清理 ---');
/* ===================================================================== */
{
  const dict = mainMod.Config?.dict || {};
  const keys = Object.keys(dict);
  ok(keys.length === 15, 'ConfigSchema 声明 15 个配置项', keys.length);
  const missingDesc = keys.filter((k) => {
    const desc = dict[k]?.meta?.description;
    return typeof desc !== 'string' || desc.trim().length === 0;
  });
  ok(missingDesc.length === 0, 'ConfigSchema 所有 15 个字段均提供非空 description', missingDesc.join(', '));

  let minErr = false;
  try {
    mainMod.Config({ auditBudgetMB: 0 });
  } catch {
    minErr = true;
  }
  ok(minErr, 'ConfigSchema 拒绝越界值 auditBudgetMB=0');

  const mainJs = readFileSync(path.join(ROOT, 'lib/main.js'), 'utf8');
  ok(!/void\s+auditStore\.dispose\(\)/.test(mainJs), 'lib/main.js 不再丢弃 auditStore.dispose() Promise');
  ok(/return\s+auditStore\.dispose\(\)/.test(mainJs), 'lib/main.js 卸载 effect 返回 auditStore.dispose() Promise');
  ok(
    /resetApprovedCalls\(\)/.test(mainJs) && /resetTargetTitles\(\)/.test(mainJs),
    'lib/main.js 卸载时清空模块级 approvedCalls 与 targetTitles 缓存'
  );
}

/* ===================================================================== */
console.log('\n--- 5. /gh 命令上下文绑定与升级指引安全 ---');
/* ===================================================================== */
{
  const commands = new Map();
  let capturedScopeArg = null;
  let capturedAuthCwd = null;
  let capturedMetaArgs = null;
  const mockExecutor = {
    resolveExecScope(inv) {
      capturedScopeArg = inv;
      return { cwd: inv?.cwd || '/resolved/cwd', sessionId: inv?.sessionId || 'sess-x' };
    },
    async checkAuth(cwd, bypass) {
      capturedAuthCwd = { cwd, bypass };
      return { installed: true, loggedIn: true, user: 'tester', scopes: ['repo'] };
    },
    async getRepoMetadata(cwd, sessionId) {
      capturedMetaArgs = { cwd, sessionId };
      return { nameWithOwner: 'o/r', url: 'https://github.com/o/r', defaultBranch: 'main' };
    },
  };
  const mockChecker = {
    getQuickStatus: () => null,
    getSourceMode: () => 'official',
    async check() {
      return { currentVersion: '0.6.1', latestVersion: '0.6.2', hasUpdate: true, upgradeCommand: 'dsh plugin add dsh-github-flow@latest' };
    },
  };

  registerGhCommand({ register: (cmd) => commands.set(cmd.name, cmd) }, mockExecutor, mockChecker);

  const ghCmd = commands.get('gh');
  const statusRes = await ghCmd.handler({
    rawInput: '',
    cwd: '/workspace/proj-1',
    sessionId: 'sess-proj-1',
    agent: { id: 'agent-1' },
  });
  ok(capturedScopeArg?.sessionId === 'sess-proj-1', '/gh handler 将完整 CommandInvocation 传给 resolveExecScope');
  ok(capturedAuthCwd?.cwd === '/workspace/proj-1' && capturedAuthCwd?.bypass === true, '/gh checkAuth 绑定当前会话 cwd 并绕过缓存');
  ok(
    capturedMetaArgs?.cwd === '/workspace/proj-1' && capturedMetaArgs?.sessionId === 'sess-proj-1',
    '/gh getRepoMetadata 绑定当前会话 cwd 与 sessionId'
  );
  ok(statusRes?.kind === 'success' && statusRes.text.includes('o/r'), '/gh 状态报告输出关联仓库');

  // 已中止 signal 立即中断
  const ac = new AbortController();
  ac.abort();
  let cmdAbortErr = null;
  try {
    await ghCmd.handler({ rawInput: '', cwd: '/workspace/proj-1', signal: ac.signal });
  } catch (e) {
    cmdAbortErr = e;
  }
  ok(isAbortError(cmdAbortErr), '/gh 在 invocation.signal 已中止时立即抛 AbortError');

  // 升级指引不得再出现危险的 npm install 命令
  const upgradeCmd = commands.get('gh-upgrade');
  const upgradeRes = await upgradeCmd.handler({ rawInput: '' });
  const upgradeMd = upgradeRes?.text || '';
  ok(!/npm\s+install\b/i.test(upgradeMd.replace(/切勿在 profile 目录执行 `npm install`/g, '')), '/gh-upgrade 不再向用户推荐 npm install 升级命令');
  ok(upgradeMd.includes('dsh plugin') && upgradeMd.includes('.tgz'), '/gh-upgrade 提供 dsh plugin 与离线 .tgz 升级路径');
}

/* ===================================================================== */
console.log('\n--- 6. WebServer 路由注册公开契约与冲突自愈 ---');
/* ===================================================================== */
{
  // 正常路径：不得碰私有字段 exact / prefixes
  let touchedPrivate = false;
  let registeredCount = 0;
  const strictWebServer = {
    get exact() {
      touchedPrivate = true;
      throw new Error('should not access private exact on normal registration');
    },
    get prefixes() {
      touchedPrivate = true;
      throw new Error('should not access private prefixes on normal registration');
    },
    register() {
      registeredCount++;
      return () => {};
    },
  };
  const noopExec = { run: async () => ({ ok: true }), checkAuth: async () => ({ installed: true, loggedIn: false }) };
  registerApiRoutes(strictWebServer, noopExec);
  ok(!touchedPrivate && registeredCount > 0, '正常注册路由全程仅走公开 webServer.register，不访问私有 exact/prefixes');

  // 重复路由冲突路径：精准自愈一次再重注册
  const exactMap = new Map([['/api/github/overview', 'stale']]);
  let retriedOverview = 0;
  const healingWebServer = {
    exact: exactMap,
    prefixes: new Map(),
    register(route) {
      if (route.kind === 'exact' && exactMap.has(route.path)) {
        throw new Error(`Duplicate route already registered: ${route.path}`);
      }
      if (route.path === '/api/github/overview') retriedOverview++;
      exactMap.set(route.path, route);
      return () => exactMap.delete(route.path);
    },
  };
  registerApiRoutes(healingWebServer, noopExec);
  ok(retriedOverview === 1, '遇到重复路由冲突时自愈清理并重注册成功');
}

/* ===================================================================== */
console.log('\n--- 7. Web Client 契约、编码、样式隔离与 d.ts 体积 ---');
/* ===================================================================== */
{
  const bundle = readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8');
  ok(/priority:\s*"extension"/.test(bundle), 'sidebarRightTabs 注册使用合法 priority: "extension"');
  ok(!/priority:\s*"plugin"/.test(bundle), 'bundle 不再包含非法 priority: "plugin"');
  ok(!/commandId:\s*"workspace\.github"/.test(bundle), 'bundle 不再声明未注册的 commandId: "workspace.github"');
  ok(
    /var inject = \["slots", "sidebarRightTabs", "sidebarRight"\];/.test(bundle),
    'Web Client inject 已收敛为实际使用的 3 个服务'
  );
  ok(!/\bcurrentPluginCtx\b/.test(bundle), '移除易内存泄漏的模块级 currentPluginCtx');
  ok(!/theme\/change/.test(bundle), '移除无效的 theme/change 事件监听器');
  ok(
    !/if\s*\([^)]*useSessions[^)]*sessionId/.test(bundle) && !/try\s*\{\s*sessionsState\s*=\s*props\.useSessions/.test(bundle),
    'GithubRightbarBody 无条件调用 props.useSessions Hook（无条件分支、无 try/catch）'
  );
  ok(
    /slots\.register\(\s*\{\s*name:\s*"sidebar\.right\.pane\.tab"[\s\S]{0,200}openResource:\s*openSidebarResource/.test(bundle),
    'sidebar.right.pane.tab 插槽通过 inject 提供 openResource 回调'
  );

  // 抽出 encodeResourceFilePath 真跑
  const fnMatch = bundle.match(/function encodeResourceFilePath\([\s\S]*?\.join\("\/"\);\s*\}/);
  ok(Boolean(fnMatch), 'bundle 中存在 encodeResourceFilePath 函数');
  if (fnMatch) {
    const encodeFn = vm.runInNewContext(`(${fnMatch[0]})`);
    ok(encodeFn('src/main.ts') === 'src/main.ts', 'encodeResourceFilePath 保留路径分隔符 /');
    ok(encodeFn('docs/my file #1.md') === 'docs/my%20file%20%231.md', 'encodeResourceFilePath 对空格与 # 做段内编码');
    ok(encodeFn('C:\\work\\a b\\c.ts') === 'C:/work/a%20b/c.ts', 'encodeResourceFilePath 归一化反斜杠并保留 Windows 盘符冒号');
  }

  // injectStyles 所有权隔离：旧 disposer 不得删除新实例的 <style>
  const prevDoc = globalThis.document;
  try {
    let headChildren = [];
    const makeStyleEl = () => {
      const attrs = new Map();
      const el = {
        id: '',
        textContent: '',
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k) ?? null; },
        remove() { headChildren = headChildren.filter((x) => x !== el); },
      };
      return el;
    };
    globalThis.document = {
      head: {
        appendChild(el) { headChildren.push(el); },
      },
      getElementById(id) {
        return headChildren.find((x) => x.id === id) || null;
      },
      createElement() {
        return makeStyleEl();
      },
    };
    const disposeA = injectStyles();
    ok(headChildren.length === 1, 'injectStyles 首次注入创建 1 个 <style>');
    const disposeB = injectStyles();
    ok(headChildren.length === 1, '二次注入复用同一 <style> 节点并转移 owner token');
    disposeA();
    ok(headChildren.length === 1, '旧实例 disposer 不得误删新实例持有的 <style>');
    disposeB();
    ok(headChildren.length === 0, '当前持有者 disposer 正确清理 <style>');
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }

  const dtsSize = statSync(path.join(ROOT, 'lib/ui/styles.d.ts')).size;
  ok(dtsSize < 2048, 'lib/ui/styles.d.ts 不再内联 100KB+ CSS 字面量类型', `${dtsSize} bytes`);
}

/* ===================================================================== */
console.log('\n--- 8. Manifest、Locale、CI 工作流与测试卫生 ---');
/* ===================================================================== */
{
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  ok(typeof pkg.engines?.dsh === 'string' && pkg.engines.dsh.length > 0, 'package.json 声明 engines.dsh', pkg.engines?.dsh);
  ok(typeof pkg.engines?.node === 'string' && pkg.engines.node.length > 0, 'package.json 声明 engines.node', pkg.engines?.node);
  ok(pkg.icon === './icon.svg', 'package.json icon 使用相对路径 ./icon.svg', pkg.icon);
  ok(pkg.exports?.['./locale/*.json'] === './locale/*.json', 'package.json exports 暴露 ./locale/*.json');
  ok(pkg.dsh?.client?.entry === undefined, 'package.json 移除无效字段 dsh.client.entry');
  ok(typeof pkg.scripts?.prepare === 'string' && !/\bpnpm\b/.test(pkg.scripts.prepare), 'prepare 脚本不硬依赖 pnpm', pkg.scripts?.prepare);
  ok(Array.isArray(pkg.files) && pkg.files.includes('locale/*.json'), 'files 包含 locale/*.json');
  ok(Array.isArray(pkg.files) && pkg.files.includes('!lib/ui/**'), 'files 排除冗余的 !lib/ui/**');
  ok(Array.isArray(pkg.files) && !pkg.files.includes('docs/'), 'files 不再整包打入 docs/plans 历史草稿');

  for (const loc of ['en', 'zh']) {
    const locPath = path.join(ROOT, 'locale', `${loc}.json`);
    ok(existsSync(locPath), `locale/${loc}.json 存在`);
    const data = JSON.parse(readFileSync(locPath, 'utf8'));
    ok(
      typeof data.meta?.title === 'string' && data.meta.title.trim().length > 0 &&
      typeof data.meta?.description === 'string' && data.meta.description.trim().length > 0,
      `locale/${loc}.json 包含非空 meta.title 与 meta.description`
    );
  }

  const ciYml = readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
  const pubYml = readFileSync(path.join(ROOT, '.github/workflows/npm-publish.yml'), 'utf8');
  ok(/node-version:\s*24/.test(ciYml), 'ci.yml 使用 Node 24');
  ok(/node-version:\s*24/.test(pubYml), 'npm-publish.yml 使用 Node 24');
  ok(/--frozen-lockfile/.test(pubYml), 'npm-publish.yml 锁定依赖安装 (--frozen-lockfile)');
  ok(/test\/run-all\.mjs/.test(pubYml), 'npm-publish.yml 发版前执行全量测试');

  const testFiles = readdirSync(HERE).filter((f) => f.endsWith('.mjs') && f !== 'phase58-dsh-audit-fixes.test.mjs');
  const leakyTests = testFiles.filter((f) => readFileSync(path.join(HERE, f), 'utf8').includes('powershell-launcher'));
  ok(leakyTests.length === 0, '所有测试文件均无硬编码本机路径', leakyTests.join(', '));
}

console.log('\n========================================');
if (failed === 0) {
  console.log(`Phase 58 DSH Audit Fixes Result: ${passed}/${passed} assertions PASSED!`);
} else {
  console.error(`Phase 58 DSH Audit Fixes Result: ${failed} FAILED, ${passed} passed`);
  process.exitCode = 1;
}
