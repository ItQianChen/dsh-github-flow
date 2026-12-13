// test/phase59-local-repos.test.mjs
//
// 容器工作区（父目录）多仓库能力：发现、面板选仓、Agent 目标解析与审核一致性。
//
// 为什么必须单列一个阶段：`hasGitDir()` 只回答「自身是不是仓库根」，旧实现据此
// 把「父目录下有 3 个仓库」显示成「本地无 Git 仓库」（issue #22）。发现逻辑一旦
// 退化，面板看起来只是「空」，没有任何报错——正是本仓最怕的那类静默失效。
//
// 本文件不 spawn git：仓库用临时目录里的 `.git` 目录 + 最小 `config` 构造，
// 状态读取失败属于预期（sandbox / 无 git 都不影响本阶段的断言）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const lib = (p) => 'file://' + path.join(ROOT, p).replace(/\\/g, '/');

const { RepoDiscovery, verifyRepoRoot } = await import(lib('lib/repo-discovery.js'));
const { RepoScope } = await import(lib('lib/repo-scope.js'));
const { GhExecutor } = await import(lib('lib/executor.js'));
const { renderRepoMarkdown } = await import(lib('lib/renderers/repo.js'));
const { getCallTarget, setCallTarget, clearCallTarget, runWithRepoTarget, currentRepoTarget } = await import(lib('lib/repo-context.js'));
const { resolveScopeFromExec } = await import(lib('lib/audit.js'));
const { watchGitMetadata } = await import(lib('lib/git-watcher.js'));
const { parseGitStatusOutput } = await import(lib('lib/executor/git-parser.js'));

let passed = 0;
let failed = 0;
function ok(cond, name, extra) {
  if (cond) { passed++; console.log(`✅ PASS: ${name}`); }
  else { failed++; console.error(`❌ FAIL: ${name}${extra !== undefined ? '  → ' + extra : ''}`); }
}

/** 造一个可被 `resolveGitDirInfo` 识别的仓库目录（.git/config 带 github remote） */
function makeRepo(dir, remote) {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  const config = remote
    ? `[remote "origin"]\n\turl = https://github.com/${remote}.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`
    : '';
  fs.writeFileSync(path.join(dir, '.git', 'config'), config, 'utf8');
  return dir;
}

const tmpRoots = [];
function makeTree() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-phase59-'));
  tmpRoots.push(root);
  return root;
}

console.log('\n--- 1. 发现器：父目录 / 深度 / 上限 / 黑名单 ---');
{
  const container = makeTree();
  makeRepo(path.join(container, 'proj-a'), 'owner/a');
  makeRepo(path.join(container, 'proj-b'));
  // 第 3 层的仓库可见，第 4 层不可见
  makeRepo(path.join(container, 'group', 'proj-c'), 'owner/c');
  makeRepo(path.join(container, 'group', 'deep', 'deeper', 'proj-d'), 'owner/d');
  // 噪音目录里的 .git 不得占用名额
  makeRepo(path.join(container, 'node_modules', 'fake'), 'owner/fake');

  const executor = new GhExecutor({});
  const discovery = new RepoDiscovery(executor);
  const scan = await discovery.discover(container);
  const rels = scan.repositories.map((r) => r.relativePath).sort();

  ok(rels.includes('proj-a') && rels.includes('proj-b'), '直属子仓库被发现', JSON.stringify(rels));
  ok(rels.includes('group/proj-c'), '第 2 层子仓库被发现', JSON.stringify(rels));
  ok(!rels.some((r) => r.includes('proj-d')), '超过深度上限的仓库不被列出', JSON.stringify(rels));
  ok(!rels.some((r) => r.includes('fake')), '黑名单目录（node_modules）里的 .git 被跳过');
  ok(scan.repositories.find((r) => r.relativePath === 'proj-a')?.repo === 'owner/a', '已关联 GitHub 的子仓库带出远端全名');
  ok(scan.repositories.find((r) => r.relativePath === 'proj-b')?.repo === null, '无远端子仓库 repo 为 null（不猜）');

  // 自身就是仓库时不再向下展开
  const self = makeRepo(path.join(makeTree(), 'solo'), 'owner/solo');
  const selfScan = await discovery.discover(self);
  ok(selfScan.repositories.length === 1 && selfScan.repositories[0].relativePath === '.', '单仓库工作区只返回自身（不展开内部）');
  ok(selfScan.complete === true, '单仓库工作区扫描为完整');

  // 缓存：同一根第二次不重复遍历（用 scannedDirs 无法直接观测，改用 force 后对象不同）
  const cached = await discovery.discover(container);
  const forced = await discovery.discover(container, { force: true });
  ok(cached.scannedDirs === forced.scannedDirs, '命中缓存与强制重扫得到一致的目录计数');
}

console.log('\n--- 2. verifyRepoRoot：越界与伪标记全部拒绝 ---');
{
  const container = makeTree();
  makeRepo(path.join(container, 'ok-repo'), 'owner/ok');
  fs.mkdirSync(path.join(container, 'not-a-repo'), { recursive: true });

  ok(verifyRepoRoot(container, 'ok-repo').length > 0, '合法相对路径返回绝对工作树根');
  let rejected = 0;
  for (const bad of ['../outside', 'C:%5Ctemp', 'not-a-repo', '']) {
    try { verifyRepoRoot(container, decodeURIComponent(bad.replace('%5C', '\\'))); } catch { rejected++; }
  }
  ok(rejected === 4, '绝对路径 / 上跳 / 非仓库目录 / 空串全部拒绝', `rejected=${rejected}`);
}

console.log('\n--- 3. 面板选仓：必须来自候选，且不完整时不自动认唯一 ---');
{
  const container = makeTree();
  makeRepo(path.join(container, 'p1'), 'owner/p1');
  makeRepo(path.join(container, 'p2'), 'owner/p2');
  const executor = new GhExecutor({});
  const scope = new RepoScope(executor, new RepoDiscovery(executor));

  let err1 = '';
  try { await scope.resolvePanel({ cwd: container }, container); } catch (e) { err1 = String(e.message || e); }
  ok(/请先选择|多个仓库|容器目录/.test(err1), '多仓库且未选择时给出可操作的错误', err1.slice(0, 80));

  const chosen = await scope.resolvePanel({ relativePath: 'p2' }, container);
  ok(chosen.relativePath === 'p2' && chosen.root.endsWith('p2'), '按相对路径解析出正确工作树');

  let err2 = '';
  try { await scope.resolvePanel({ relativePath: 'p9' }, container); } catch (e) { err2 = String(e.message || e); }
  ok(/不在当前工作区的候选清单内/.test(err2), '候选之外的路径被拒绝');

  // 空容器：可操作错误而不是「无 Git 仓库」的静默空态
  const empty = makeTree();
  let err3 = '';
  try { await scope.resolvePanel({ cwd: empty }, empty); } catch (e) { err3 = String(e.message || e); }
  ok(/没有发现 Git 仓库/.test(err3), '空容器给出明确原因', err3.slice(0, 60));
}

console.log('\n--- 4. Agent 目标解析：远端 / 本地副本 / 写操作歧义 ---');
{
  const container = makeTree();
  makeRepo(path.join(container, 'web-main'), 'team/web');
  makeRepo(path.join(container, 'web-feature'), 'team/web');
  makeRepo(path.join(container, 'api'), 'team/api');
  makeRepo(path.join(container, 'local-only'));

  const executor = new GhExecutor({});
  const scope = new RepoScope(executor, new RepoDiscovery(executor));
  const execFor = (name, args) => ({ name, arguments: args, cwd: container, callId: 'c-' + Math.random().toString(36).slice(2) });

  // 纯远端：容器里即使有同名多副本，也不需要选本地副本
  const remoteOnly = await scope.bindForCall(execFor('github_pr', { action: 'list', repo: 'team/api' }));
  ok(remoteOnly.error === undefined && remoteOnly.target?.remoteRepo === 'team/api', '纯远端调用直接解析远端，不强制选本地副本');
  ok(remoteOnly.target?.repoRoot === undefined, '纯远端调用不绑定本地工作树');

  // 依赖工作树 + 同远端多副本：不猜
  const ambiguous = await scope.bindForCall(execFor('github_pr', { action: 'checkout', repo: 'team/web', pr_number: 1 }));
  ok(/多个本地副本/.test(String(ambiguous.error || '')), '同远端多副本时要求明确 local_repo');

  // 显式 local_repo：命中并绑定工作树
  const local = await scope.bindForCall(execFor('github_pr', { action: 'checkout', repo: 'team/web', pr_number: 1, local_repo: 'web-feature' }));
  ok(local.error === undefined && local.target?.repoRoot?.endsWith('web-feature'), 'local_repo 解析到具体工作树');
  ok(local.target?.workspaceCwd === container, '文件参数基准仍是会话工作区');

  // repo 与 local_repo 不一致：拒绝
  const mismatch = await scope.bindForCall(execFor('github_pr', { action: 'create', repo: 'team/api', local_repo: 'web-feature' }));
  ok(/不一致/.test(String(mismatch.error || '')), 'repo 与 local_repo 冲突时拒绝');

  // 无远端纯本地仓库：本地动作可用，且不访问网络
  const pureLocal = await scope.bindForCall(execFor('github_task', { action: 'prepare_release', local_repo: 'local-only' }));
  ok(pureLocal.error === undefined && pureLocal.target?.repoRoot?.endsWith('local-only'), '无远端仓库仍可作为本地动作目标');
  ok(!pureLocal.target?.remoteRepo, '无远端仓库不伪造远端身份');

  /*
   * 边界修正（复审发现）：只有「需要本地工作树」的调用才必须解析目标。
   * `github_api` / `github_help` / 纯远端写没有 repo 参数或不需要工作树，
   * 曾经被一刀切成「写操作必须证明目标」，实测会把 github_api 整块废掉。
   */
  const apiWrite = await scope.bindForCall(execFor('github_api', { endpoint: 'repos/team/api/issues', method: 'POST' }));
  ok(apiWrite.error === undefined, 'github_api（无 repo 参数）在容器工作区不被误拦');
  ok(apiWrite.target?.repoRoot === undefined, 'github_api 不绑定本地工作树（端点自带仓库）');

  const help = await scope.bindForCall(execFor('github_help', { topic: 'overview' }));
  ok(help.error === undefined, '无仓库语义的 github_help 不被误拦');

  const remoteWrite = await scope.bindForCall(execFor('github_label', { action: 'create', repo: 'team/api', name: 'x' }));
  ok(remoteWrite.error === undefined && remoteWrite.target?.remoteRepo === 'team/api', '纯远端写按 repo 直通，不强制本地副本');

  // 但「需要工作树」的写仍然必须能定位：没有目标就拒绝，绝不挑第一个
  const worktreeWriteNoTarget = await scope.bindForCall(execFor('github_pr', { action: 'checkout', pr_number: 1 }));
  ok(/多个仓库|无法确定目标/.test(String(worktreeWriteNoTarget.error || '')), '需要工作树的写操作缺少目标时硬失败');
}

console.log('\n--- 5. 调用级绑定：审核 / 执行 / 记录共用同一份目标 ---');
{
  const target = { workspaceCwd: '/ws', repoRoot: '/ws/proj-a', relativePath: 'proj-a', remoteRepo: 'owner/a', source: 'local-repo' };
  setCallTarget('call-1', target);
  ok(getCallTarget('call-1')?.remoteRepo === 'owner/a', '按 callId 能取回本次调用的目标');

  const scopeFromExec = resolveScopeFromExec({ resolveExecScope: () => ({ cwd: '/ws' }) }, { callId: 'call-1' }, {});
  ok(scopeFromExec.repo === 'owner/a' && scopeFromExec.cwd === '/ws/proj-a', '操作记录优先采用已绑定的目标');

  let seen;
  runWithRepoTarget(target, () => { seen = currentRepoTarget(); });
  ok(seen?.repoRoot === '/ws/proj-a', 'ALS 作用域内可读到本次目标');
  ok(currentRepoTarget() === undefined, '作用域外不残留目标');

  clearCallTarget('call-1');
  ok(getCallTarget('call-1') === undefined, '清理后绑定消失');
}

console.log('\n--- 6. worktree 监听：gitfile 指针要跟到真实元数据目录 ---');
{
  const main = makeTree();
  const worktree = path.join(main, 'wt');
  const metaDir = path.join(main, '.git', 'worktrees', 'wt');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(metaDir, 'HEAD'), 'ref: refs/heads/feat\n', 'utf8');
  fs.writeFileSync(path.join(metaDir, 'index'), '', 'utf8');
  fs.writeFileSync(path.join(worktree, '.git'), `gitdir: ${metaDir}\n`, 'utf8');

  let fired = 0;
  const stop = watchGitMetadata(worktree, () => { fired++; }, { debounceMs: 40, timeoutMs: 5_000 });
  // 改局部 HEAD（worktree 的分支切换就写这里）：普通 clone 的监听器此处会完全收不到
  fs.writeFileSync(path.join(metaDir, 'HEAD'), 'ref: refs/heads/other\n', 'utf8');
  await new Promise((r) => setTimeout(r, 300));
  stop();
  ok(fired >= 1, 'worktree 的元数据改动能触发监听回调（gitfile 指针被正确解析）', `fired=${fired}`);

  // 普通克隆仍按自身 .git 目录监听
  const plain = makeRepo(path.join(makeTree(), 'plain'), 'owner/plain');
  let plainFired = 0;
  const stopPlain = watchGitMetadata(plain, () => { plainFired++; }, { debounceMs: 40, timeoutMs: 5_000 });
  fs.writeFileSync(path.join(plain, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
  await new Promise((r) => setTimeout(r, 300));
  stopPlain();
  ok(plainFired >= 1, '普通仓库监听行为未受影响', `fired=${plainFired}`);
}

console.log('\n--- 7. 右栏路径归属：注册工作区之外一律拒绝 ---');
{
  const wsRoot = makeTree();
  makeRepo(path.join(wsRoot, 'proj-a'), 'owner/a');
  const outside = makeRepo(path.join(makeTree(), 'elsewhere'), 'owner/x');
  const executor = new GhExecutor({});
  const scope = new RepoScope(executor, new RepoDiscovery(executor));
  const workspaces = [{ id: 'ws-1', title: 'ws', path: wsRoot, sessionIds: [], updatedAt: '' }];

  ok(scope.isWithinKnownWorkspace(wsRoot, workspaces) === true, '工作区根自身被认作合法');
  ok(scope.isWithinKnownWorkspace(path.join(wsRoot, 'proj-a'), workspaces) === true, '工作区内的子仓库被认作合法');
  ok(scope.isWithinKnownWorkspace(outside, workspaces) === false, '工作区之外的仓库被拒绝（不再能拿任意 cwd 探测）');
  ok(scope.isWithinKnownWorkspace(path.join(wsRoot, '..', path.basename(outside)), workspaces) === false, '上跳路径同样被拒绝');

  /*
   * 按候选解析（服务端唯一授权来源）：
   *  - 候选内 → 解析出真实工作树；
   *  - 工作区内、但**被扫描排除**的目录（例如第 4 层）→ 拒绝，不能靠猜路径访问。
   */
  const deep = path.join(wsRoot, 'g', 'd', 'e', 'deep-repo');
  makeRepo(deep, 'owner/deep');
  const resolved = await scope.resolvePanelRoot(wsRoot, 'proj-a');
  ok(resolved.root.endsWith('proj-a') && resolved.relativePath === 'proj-a', '按相对路径解析出候选工作树');
  let deepErr = '';
  try { await scope.resolvePanelRoot(wsRoot, 'g/d/e/deep-repo'); } catch (e) { deepErr = String(e.message || e); }
  ok(/不在当前工作区的候选清单内/.test(deepErr), '工作区内但被扫描排除的目录不可通过猜路径访问', deepErr.slice(0, 60));
}

console.log('\n--- 8. 空仓库（git init 后无提交）与面板刷新 ---');
{
  // 实测输出：`## No commits yet on master`——按空格切会得到分支名 "No"
  const unborn = parseGitStatusOutput('## No commits yet on master\n', 20);
  ok(unborn?.branch === 'master', '「No commits yet」形态解析出真实分支名，而不是 "No"', unborn?.branch);
  ok(unborn?.dirtyCount === 0 && unborn?.hasUpstream === false, '空仓库判定为干净且无上游');

  const unbornDirty = parseGitStatusOutput('## No commits yet on main\n?? a.txt\n', 20);
  ok(unbornDirty?.branch === 'main' && unbornDirty?.dirtyCount === 1, '空仓库里的未跟踪文件仍被计入');

  const legacy = parseGitStatusOutput('## Initial commit on main\n', 20);
  ok(legacy?.branch === 'main', '旧版 git 的「Initial commit on」同样解析正确', legacy?.branch);

  // 面板请求必须传「会话目录 + 候选相对路径」，而不是把绝对路径交给后端猜
  const bundleSrc = fs.readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8');
  ok(bundleSrc.includes('repoQuery('), '客户端用统一的 repoQuery 组装请求参数');
  ok(bundleSrc.includes('&relativePath='), '客户端把候选相对路径传给服务端（由服务端解析授权）');
  ok(bundleSrc.includes('getStoredRightbarStateFilter(viewCwd'), '筛选偏好按显示仓库隔离');
}

console.log('\n--- 9. list_local 渲染：模型能直接消费相对路径 ---');
{
  const md = renderRepoMarkdown({ action: 'list_local' }, {
    complete: true,
    reasons: [],
    repositories: [
      { relativePath: 'web-main', repo: 'team/web', branch: 'main', dirtyCount: 0, ahead: 0, behind: 0 },
      { relativePath: 'local-only', repo: null, branch: 'dev', dirtyCount: null, ahead: null, behind: null },
    ],
  });
  ok(md.includes('`web-main`') && md.includes('team/web'), '清单含 relativePath 与 repo 两列');
  ok(md.includes('无 GitHub 远端'), '无远端仓库显式标注');
  ok(md.includes('状态未知'), '状态读取失败不显示为「干净」');
  ok(md.includes('local_repo') && md.includes('repo'), '给出两种指定方式的指引');

  const incomplete = renderRepoMarkdown({ action: 'list_local' }, {
    complete: false, reasons: ['本地仓库发现在时间预算内未完成'], repositories: [
      { relativePath: 'only-one', repo: 'o/r', branch: 'main', dirtyCount: 0, ahead: 0, behind: 0 },
    ],
  });
  ok(incomplete.includes('清单不完整'), '扫描不完整显式告警，避免被当成「只有一个」');
}

console.log('\n--- 10. 产物完整性：客户端 bundle 必须已聚合且完成注册 ---');
{
  /*
   * 为什么把产物检查放进这个阶段：本次真实事故——只跑 `tsc` 没跟 `scripts/build.mjs`，
   * `lib/client.js` 被覆盖回「带 ESM import 的未聚合形态」。浏览器按经典脚本执行会直接
   * 语法失败，宿主报 `loaded without registering "dsh-github-flow" via __ModuleLoader__.load`，
   * 而 tsc 与所有单测都照常通过。产物损坏只能靠对产物本身断言来拦。
   */
  const bundle = fs.readFileSync(path.join(ROOT, 'lib/client.js'), 'utf8');
  ok(bundle.includes('__ModuleLoader__.load('), '客户端产物调用了 __ModuleLoader__.load');
  ok(/id:\s*"dsh-github-flow"/.test(bundle), '注册 id 与包名一致');
  ok((bundle.match(/\/\/ ---- \[Bundled: /g) || []).length >= 20, '前端子模块已内联（build.mjs 聚合过）');
  ok(!/^\s*import\s+[^;]+from\s+['"]/m.test(bundle), '产物不含 ESM import（浏览器按经典脚本执行不会语法失败）');
  /*
   * 尾部必须是「factory 闭合 + load 调用闭合」。
   * 本次真实事故二：`tsc` 语法失败（诊断走 stdout，被只统计 stderr 的检查漏掉），
   * `build.mjs` 于是在旧产物上继续加工，最终 bundle 缺了 `}` 和 `});`——
   * 浏览器解析到 `return module.exports;` 直接 SyntaxError，模块从未注册。
   */
  ok(/\}\s*\}\);\s*$/.test(bundle), '产物尾部完整（factory 与 load 调用均已闭合，未被截断）');
}

for (const dir of tmpRoots) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

console.log('\n========================================');
if (failed === 0) console.log(`Phase 59 Local Repos Result: ${passed}/${passed} assertions PASSED!`);
else { console.error(`Phase 59 Local Repos Result: ${failed} FAILED, ${passed} passed`); process.exitCode = 1; }
