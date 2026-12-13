/**
 * 动作类路由：缓存强制刷新 + 右侧栏快捷操作（create_pr/create_issue/open_browser/open_terminal）。
 * 共同特征：POST 触发、读少写多、无缓存语义，与概览类路由的演进方向不同。
 */
import { spawn } from 'node:child_process';
import { hasGitDir } from '../workspace.js';
import { tryReadWorkspaces } from '../workspace.js';
import { watchGitMetadata } from '../git-watcher.js';
import { isSafeExternalUrl, sendJson, guardLocalWrite } from './route-helpers.js';
/**
 * 构造「在新终端窗口运行命令」的平台命令（execFile 数组形态，不经 shell）。
 *
 * Issue #2 修复要点：
 * - Windows：cmd.exe（显式 .exe，规避 GUI 父进程 PATH 解析差异）+ start 的窗口标题
 *   占位 "DSH GitHub"——start 的首个带引号参数会被解析为标题而非程序，占位后
 *   powershell.exe 才能被稳定识别为目标程序；
 * - macOS：osascript 驱动 Terminal.app，命令经引号转义拼入 AppleScript；
 * - Linux：发行版终端二进制与参数形态各异（gnome-terminal 用 `--`、konsole 用
 *   `-e`、xfce4-terminal 用 `-x`），单一硬编码在主流桌面大概率不存在——由
 *   detectLinuxTerminal 按探测结果返回对应形态。
 */
export function buildTerminalCommand(command) {
    if (process.platform === 'win32') {
        return {
            bin: 'cmd.exe',
            // -NoProfile 是 Windows 兼容基线：powershell.exe 是全量自带的 5.1，其默认执行
            // 策略常为 Restricted——加载用户 profile（如 conda init 写入的）会就地报
            // UnauthorizedAccess 红错（实测：winget 安装仍正常，但启动噪音吓人）。
            // 白名单命令（gh/winget/brew/apt）均不依赖用户 profile 环境；pwsh 7 是个人
            // 安装不作依赖，-NoProfile 在 5.1/7 语义一致，一并消除该类报错并加速启动。
            args: ['/c', 'start', 'DSH GitHub', 'powershell.exe', '-NoExit', '-NoProfile', '-Command', command],
        };
    }
    if (process.platform === 'darwin') {
        // AppleScript 字符串内的双引号以 \" 转义；白名单命令虽无引号，仍统一转义防未来扩展踩坑
        const escaped = command.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        return {
            bin: 'osascript',
            args: [
                '-e', `tell application "Terminal" to do script "${escaped}"`,
                '-e', 'tell application "Terminal" to activate',
            ],
        };
    }
    if (process.platform === 'linux') {
        const terminal = detectLinuxTerminal();
        if (!terminal)
            return null;
        // 各终端「执行命令并保持窗口」的参数形态不同：
        // - gnome-terminal -- <sh> -c：新版 -e 已弃用，-- 后直接跟命令行
        // - konsole/xfce4-terminal/xterm：-e/-x 执行，sh -c + exec 保交互语义
        //   （命令结束后 exec sh 落回交互 shell，窗口不闪退）
        const shArgs = ['sh', '-c', `${command}; exec sh`];
        switch (terminal) {
            case 'gnome-terminal': return { bin: 'gnome-terminal', args: ['--', ...shArgs] };
            case 'konsole': return { bin: 'konsole', args: ['-e', ...shArgs] };
            case 'xfce4-terminal': return { bin: 'xfce4-terminal', args: ['-x', ...shArgs] };
            case 'x-terminal-emulator': return { bin: 'x-terminal-emulator', args: ['-e', ...shArgs] };
            case 'xterm': return { bin: 'xterm', args: ['-e', ...shArgs] };
            default: return null;
        }
    }
    return null;
}
/** Linux 终端探测结果缓存（进程级）：which 探测有子进程成本，会话内只做一次 */
let cachedLinuxTerminal;
/**
 * 探测当前 Linux 桌面可用的终端模拟器（按桌面占有率排序）。
 * 返回 null 表示全部不可用——调用方据此走失败分支而非硬编码赌一个。
 */
function detectLinuxTerminal() {
    if (cachedLinuxTerminal !== undefined)
        return cachedLinuxTerminal;
    const candidates = ['gnome-terminal', 'konsole', 'xfce4-terminal', 'x-terminal-emulator', 'xterm'];
    try {
        const { execFileSync } = require('node:child_process');
        for (const name of candidates) {
            try {
                execFileSync('which', [name], { stdio: 'ignore', timeout: 2_000 });
                cachedLinuxTerminal = name;
                return name;
            }
            catch { /* 该候选不存在，试下一个 */ }
        }
    }
    catch { /* which 本身不可用（极端环境），视为无可用终端 */ }
    cachedLinuxTerminal = null;
    return null;
}
/** 测试辅助：重置 Linux 终端探测缓存（便于单测注入不同探测环境） */
export function resetLinuxTerminalCache() {
    cachedLinuxTerminal = undefined;
}
/**
 * 执行终端唤起并等待真实结果（Issue #2 核心修复：不再先斩后奏报假成功）。
 * start/osascript 场景下命令随宿主立即退出，close 即代表唤起动作用的成败；
 * err 与 stderr 原样上抛给调用方决定 HTTP 语义。
 */
function launchTerminalAndWait(command) {
    return new Promise((resolve) => {
        const built = buildTerminalCommand(command);
        if (!built) {
            resolve({ ok: false, error: '未找到可用的系统终端（Linux 下请先安装 gnome-terminal / konsole 等任一终端模拟器）' });
            return;
        }
        // stdio 必须忽略：start 唤起的交互式窗口会继承 execFile 的 stdout/stderr 管道句柄，
        // -NoExit 窗口存活期间管道永不关闭——回调要等满 10s 超时甚至不触发（实测复现：
        // 唤起成功的窗口让 HTTP 响应挂起 10s+）。交互终端本就不该捕获输出；stdio ignore
        // 后等待语义回归 cmd.exe 自身退出（start 创建窗口后立即返回，亚秒级）。
        // 改用原生 spawn：execFile 的类型与实现都强制 stdout 管道捕获，而交互终端唤起
        // 场景需要的恰恰是「不捕获」——spawn 的 stdio:'ignore' 是官方支持的干净形态。
        const child = spawn(built.bin, built.args, {
            stdio: 'ignore',
            detached: false,
        });
        // 10s 兜底超时：正常路径 cmd.exe start 毫秒级返回；超时视为唤起故障并如实回传
        let timedOut = false;
        const killTimer = setTimeout(() => { timedOut = true; child.kill(); }, 10_000);
        child.on('error', (err) => {
            clearTimeout(killTimer);
            resolve({ ok: false, error: err.message });
        });
        child.on('close', (code) => {
            clearTimeout(killTimer);
            if (code === 0) {
                resolve({ ok: true });
            }
            else if (timedOut) {
                // kill 触发的 close 是 code=null——如实归因为超时而非"退出码 null"
                resolve({ ok: false, error: '终端启动命令 10 秒未返回（可能被安全软件拦截）' });
            }
            else {
                resolve({ ok: false, error: `终端启动命令退出码 ${code}` });
            }
        });
    });
}
export function registerActionRoutes(deps, executor, cacheMap, globalCache) {
    const { bindRoute } = deps;
    /*
     * 右栏本地端点统一的前置门禁：目录必须真的属于某个已注册工作区。
     *
     * 为什么需要：这些端点由前端传 `cwd`，历史实现只检查「这个目录里有 .git」，
     * 等价于「本机任意带 .git 的目录都能被读」。引入按仓库切换之后，请求路径
     * 会带上子仓库绝对路径，来源更多，这道门就更不能省。子仓库必然位于已注册
     * 工作区之下，因此收紧后正常选择不受影响。
     */
    const isRegisteredWorktree = (target) => {
        if (!target)
            return true;
        if (!deps.repoScope)
            return true; // 旧调用方 / 单测：保持历史行为
        try {
            const { workspaces, error } = tryReadWorkspaces();
            if (error)
                return true; // 读不到工作区注册表时不做二次收紧，避免把面板打成不可用
            return deps.repoScope.isWithinKnownWorkspace(target, workspaces);
        }
        catch {
            return true;
        }
    };
    /**
     * 把「会话目录 + 候选相对路径」解析成本次请求真正要操作的目录。
     *
     * 为什么不再直接信 `cwd`：`cwd` 由浏览器传入，历史上只靠 `hasGitDir` 兜底，
     * 等于「工作区内任意带 .git 的目录都能读」——包括被扫描排除的第 4 层目录。
     * 现在若有 `relativePath`，一律走服务端候选解析（唯一授权来源）；
     * 旧客户端只传 `cwd` 时保留向后兼容，但仍要过工作区归属校验。
     */
    const resolveLocalTarget = async (url) => {
        const workspaceCwd = url.searchParams.get('cwd') || '';
        const relativePath = url.searchParams.get('relativePath') || '';
        if (!workspaceCwd)
            return { error: '缺少 cwd（会话工作区目录）' };
        if (relativePath && deps.repoScope) {
            try {
                const resolved = await deps.repoScope.resolvePanelRoot(workspaceCwd, relativePath);
                return { root: resolved.root };
            }
            catch (err) {
                return { error: err?.message || `无法解析仓库：${relativePath}` };
            }
        }
        if (!isRegisteredWorktree(workspaceCwd)) {
            return { error: '该目录不属于任何已注册工作区，已拒绝访问' };
        }
        return { root: workspaceCwd };
    };
    // 1. 强制刷新缓存
    bindRoute({
        kind: 'exact',
        path: '/api/github/refresh',
        handler: async (req, res) => {
            // 只接受 POST：这个端点没有方法约束时，任意网页可用 <img src> 触发 GET，
            // 等于给「清空缓存」开了个跨站后门。前端两处调用都是 POST。
            if (req.method !== 'POST') {
                sendJson(res, 405, { ok: false, message: '仅支持 POST 请求' });
                return;
            }
            // 无请求体，只校验 Origin。
            if (!guardLocalWrite(req, res))
                return;
            // 连容灾底座一起清：用户点「重试刷新」的语义是「宁可空白也重来」。
            // 只清活动缓存会留下一个致命死角——失败分支从不写缓存，于是 fallback
            // 里的旧快照一旦冻结就永久生效（仓库身份改错了也永远出不来），
            // 刷新按钮点了等于没点。
            //
            // 第一段清的是本分组自己持有的两个缓存（无注册表的简易测试也能照常工作）；
            // 第二段扫注册表，把其余缓存（如组织视图）一并作废——新增缓存只需注册，
            // 不必回来改这里。重复清同一实例是幂等的，代价为零。
            cacheMap.clear({ keepFallback: false });
            globalCache.clear({ keepFallback: false });
            deps.caches?.clearAll({ keepFallback: false });
            sendJson(res, 200, { ok: true, message: '缓存已清空，下次读取将拉取最新数据' });
        },
    });
    // 2. 右侧栏快捷操作代理接口
    bindRoute({
        kind: 'exact',
        path: '/api/github/action',
        handler: async (req, res) => {
            if (req.method !== 'POST') {
                sendJson(res, 405, { ok: false, message: '仅支持 POST 请求' });
                return;
            }
            // 跨站门禁：本地服务上的写操作不能被任意网页用 simple request 触发。
            if (!guardLocalWrite(req, res, { requireJson: true }))
                return;
            // 请求体上限：这些 action 的载荷都是短参数（标题/分支/PR 编号），
            // 正常远小于 1KB。裸 `body += chunk` 无上限意味着一个超大 POST 能把
            // 整个请求体堆进进程内存——本地服务也不该留这种自伤通道。
            const MAX_ACTION_BODY_BYTES = 256 * 1024;
            let body = '';
            let bodyBytes = 0;
            let bodyTooLarge = false;
            req.on('data', (chunk) => {
                if (bodyTooLarge)
                    return;
                bodyBytes += chunk.length;
                if (bodyBytes > MAX_ACTION_BODY_BYTES) {
                    bodyTooLarge = true;
                    body = '';
                    // 报 KB 而非字节数：262144 这种数字对人没有意义
                    sendJson(res, 413, { ok: false, error: `请求体超过 ${MAX_ACTION_BODY_BYTES / 1024}KB 上限` });
                    req.destroy();
                    return;
                }
                body += chunk;
            });
            req.on('end', async () => {
                if (bodyTooLarge)
                    return;
                try {
                    const payload = body ? JSON.parse(body) : {};
                    let cwd = payload.cwd || process.cwd();
                    /*
                     * 兜底 /action 通道同样要过工作区归属校验。
                     *
                     * 为什么不能只管新路由：这个入口历史上承载了「主路由 404 时回退」的兼容路径，
                     * 前端在旧宿主上会走它。只收紧新路由等于留一个可以绕过去的后门。
                     */
                    const LOCAL_ACTIONS = new Set([
                        'file_diff', 'get_file_diff',
                        'commit_diff', 'get_commit_diff',
                        'uncommitted_files', 'get_uncommitted_files',
                        'switch_branch',
                    ]);
                    if (LOCAL_ACTIONS.has(payload.action)) {
                        const relativePath = typeof payload.relativePath === 'string' ? payload.relativePath.trim() : '';
                        if (relativePath && deps.repoScope) {
                            try {
                                const resolved = await deps.repoScope.resolvePanelRoot(cwd, relativePath);
                                cwd = resolved.root;
                            }
                            catch (err) {
                                sendJson(res, 400, { ok: false, error: err?.message || '无法解析目标仓库' });
                                return;
                            }
                        }
                        else if (!isRegisteredWorktree(cwd)) {
                            sendJson(res, 403, { ok: false, error: '该路径不属于任何已注册工作区，已拒绝访问' });
                            return;
                        }
                    }
                    switch (payload.action) {
                        case 'create_pr': {
                            const cmd = ['pr', 'create', '--title', payload.title || 'Update', '--body', payload.body || 'Created from DSH Rightbar'];
                            if (payload.draft)
                                cmd.push('--draft');
                            const r = await executor.run(cmd, { cwd });
                            if (!r.ok)
                                throw new Error(r.error);
                            sendJson(res, 200, { ok: true, message: 'PR 创建成功', url: r.rawOutput });
                            break;
                        }
                        case 'create_issue': {
                            const cmd = ['issue', 'create', '--title', payload.title || 'New Issue', '--body', payload.body || 'Created from DSH Rightbar'];
                            const r = await executor.run(cmd, { cwd });
                            if (!r.ok)
                                throw new Error(r.error);
                            sendJson(res, 200, { ok: true, message: 'Issue 创建成功', url: r.rawOutput });
                            break;
                        }
                        case 'open_browser': {
                            // 原实现把 payload.url 直接拼进 shell 字符串再交给 exec()，
                            // 形如 https://x" & calc & " 的 URL 可闭合引号并追加任意命令——本机任意页面
                            // 都能通过 POST 这个端点触发命令执行。
                            // 现在改为：先用 URL 解析白名单协议，再用 execFile 参数数组传递，全程不经过 shell。
                            if (!isSafeExternalUrl(payload.url)) {
                                throw new Error('url 参数无效：只允许 http/https 开头的完整地址');
                            }
                            const { execFile } = await import('node:child_process');
                            const [bin, args] = process.platform === 'win32'
                                ? ['cmd', ['/c', 'start', '', payload.url]]
                                : process.platform === 'darwin'
                                    ? ['open', [payload.url]]
                                    : ['xdg-open', [payload.url]];
                            // 不 await，也不让打开失败反向影响接口语义；仅记录以便排查
                            execFile(bin, args, (err) => {
                                if (err)
                                    console.warn('[dsh-github-flow] 打开浏览器失败:', err?.message || err);
                            });
                            sendJson(res, 200, { ok: true, message: '已在浏览器打开' });
                            break;
                        }
                        case 'open_terminal': {
                            const command = typeof payload.command === 'string' ? payload.command.trim() : 'gh auth login';
                            // 严格白名单过滤，严防任意命令注入
                            const allowedCommands = [
                                'gh auth login',
                                'winget install --id GitHub.cli',
                                'brew install gh',
                                'sudo apt install gh',
                                'sudo dnf install gh',
                            ];
                            if (!allowedCommands.includes(command)) {
                                throw new Error(`不支持唤起该指令: ${command}`);
                            }
                            // Issue #2 修复：等待真实唤起结果再回传——旧实现 execFile 异步回调吞错、
                            // 路由先行返回 ok:true，导致终端弹不弹都提示成功。
                            const launch = await launchTerminalAndWait(command);
                            if (!launch.ok) {
                                sendJson(res, 500, {
                                    ok: false,
                                    message: `唤起终端失败：${launch.error}。请手动打开系统终端执行：${command}`,
                                });
                                return;
                            }
                            sendJson(res, 200, { ok: true, message: '已唤起系统终端' });
                            break;
                        }
                        case 'switch_branch': {
                            const branch = typeof payload.branch === 'string' ? payload.branch.trim() : '';
                            if (!branch) {
                                sendJson(res, 400, { ok: false, error: '缺少目标分支名称' });
                                return;
                            }
                            const r = await executor.switchGitBranch(cwd, branch);
                            if (!r.ok) {
                                sendJson(res, 400, { ok: false, error: r.error });
                                return;
                            }
                            cacheMap.clear();
                            sendJson(res, 200, { ok: true, currentBranch: r.currentBranch, message: `已成功切换到分支 ${r.currentBranch}` });
                            break;
                        }
                        case 'set_default_repo':
                        case 'set_active_repo': {
                            const target = typeof payload.repo === 'string' ? payload.repo.trim() : (typeof payload.remote === 'string' ? payload.remote.trim() : '');
                            if (!target) {
                                sendJson(res, 400, { ok: false, error: '缺少目标仓库全名或 remote 别名' });
                                return;
                            }
                            const r = await executor.setDefaultRepo(cwd, target);
                            if (!r.ok) {
                                sendJson(res, 400, { ok: false, error: r.error });
                                return;
                            }
                            // 彻底重置缓存（包含容灾快照），使下一次概览请求立即以新基准重新发起探测
                            cacheMap.clear({ keepFallback: false });
                            globalCache.clear({ keepFallback: false });
                            sendJson(res, 200, {
                                ok: true,
                                target: r.target,
                                message: `已成功将基准仓库切换为 ${r.target}`,
                            });
                            break;
                        }
                        case 'file_diff':
                        case 'get_file_diff': {
                            const fileTarget = typeof payload.file === 'string' ? payload.file.trim() : (typeof payload.filePath === 'string' ? payload.filePath.trim() : '');
                            if (!fileTarget) {
                                sendJson(res, 400, { ok: false, error: '缺少目标文件路径' });
                                return;
                            }
                            const resolvedCwd = executor.resolveWorkspaceCwd(cwd);
                            const r = await executor.getFileDiff(resolvedCwd, fileTarget);
                            sendJson(res, 200, { ok: r.ok, data: r, error: r.error });
                            break;
                        }
                        case 'commit_diff':
                        case 'get_commit_diff': {
                            // 与 get_file_diff 同构：只读查询走 POST 是为了让 Agent/脚本复用同一个
                            // action 通道，外层形状保持一致（ok/data/error），调用方不必区分两套契约
                            const commitSha = typeof payload.sha === 'string' ? payload.sha.trim() : '';
                            if (!commitSha) {
                                sendJson(res, 400, { ok: false, error: '缺少必需的 sha 参数' });
                                return;
                            }
                            const resolvedCwd = executor.resolveWorkspaceCwd(cwd);
                            const r = await executor.getCommitDiff(resolvedCwd, commitSha);
                            sendJson(res, 200, { ok: r.ok, data: r, error: r.error });
                            break;
                        }
                        case 'uncommitted_files':
                        case 'get_uncommitted_files': {
                            const limit = Math.min(Math.max(1, Number(payload.limit) || 15), 100);
                            const skip = Math.max(0, Number(payload.skip) || 0);
                            const resolvedCwd = executor.resolveWorkspaceCwd(cwd);
                            const r = await executor.getUncommittedFiles(resolvedCwd, limit, skip);
                            sendJson(res, 200, { ok: true, data: r });
                            break;
                        }
                        case 'pr_detail':
                        case 'get_pr_detail': {
                            const prNumber = Number(payload.number || payload.prNumber);
                            const targetRepo = typeof payload.repo === 'string' ? payload.repo.trim() : undefined;
                            const r = await executor.getPrDetail(cwd, prNumber, targetRepo);
                            sendJson(res, r.ok ? 200 : 400, r);
                            break;
                        }
                        case 'issue_detail':
                        case 'get_issue_detail': {
                            // 与 pr_detail 对称的 Issue 详情通道：供 POST 调用方（Agent/脚本）复用，
                            // 与 GET /api/github/issue-detail 共用同一个 executor 方法。
                            const issueNumber = Number(payload.number || payload.issueNumber || payload.issue_number);
                            const targetRepo = typeof payload.repo === 'string' ? payload.repo.trim() : undefined;
                            const r = await executor.getIssueDetail(cwd, issueNumber, targetRepo);
                            sendJson(res, r.ok ? 200 : 400, r);
                            break;
                        }
                        default:
                            sendJson(res, 400, { ok: false, message: `未知的操作类型: ${payload.action}` });
                    }
                }
                catch (err) {
                    // 客户端发来的畸形 JSON 是 400，不是服务端故障；顺带不再把解析器内部消息透出去
                    if (err instanceof SyntaxError) {
                        sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' });
                        return;
                    }
                    sendJson(res, 500, { ok: false, error: err.message || '操作执行失败' });
                }
            });
        },
    });
    // 3. 读取当前工作区的所有 Git 分支列表（纯本地只读，毫秒级响应）
    bindRoute({
        kind: 'exact',
        path: '/api/github/branches',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const url = new URL(req.url || '', 'http://127.0.0.1');
                const cwd = url.searchParams.get('cwd') || undefined;
                const result = await executor.getGitBranches(cwd);
                if (!result) {
                    sendJson(res, 404, { ok: false, error: '当前工作区不是 Git 仓库或无法读取分支' });
                    return;
                }
                sendJson(res, 200, { ok: true, data: result });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '读取分支列表失败' });
            }
        },
    });
    // 4. 切换当前工作区的 Git 分支（带未提交变更防护与合法性校验）
    bindRoute({
        kind: 'exact',
        path: '/api/github/branch-switch',
        handler: async (req, res) => {
            if (req.method !== 'POST') {
                sendJson(res, 405, { ok: false, message: '仅支持 POST 请求' });
                return;
            }
            // 跨站门禁：切分支是本服务最危险的写操作，与 /action 同一套校验。
            if (!guardLocalWrite(req, res, { requireJson: true }))
                return;
            // 请求体上限：这些 action 的载荷都是短参数（标题/分支/PR 编号），
            // 正常远小于 1KB。裸 `body += chunk` 无上限意味着一个超大 POST 能把
            // 整个请求体堆进进程内存——本地服务也不该留这种自伤通道。
            const MAX_ACTION_BODY_BYTES = 256 * 1024;
            let body = '';
            let bodyBytes = 0;
            let bodyTooLarge = false;
            req.on('data', (chunk) => {
                if (bodyTooLarge)
                    return;
                bodyBytes += chunk.length;
                if (bodyBytes > MAX_ACTION_BODY_BYTES) {
                    bodyTooLarge = true;
                    body = '';
                    // 报 KB 而非字节数：262144 这种数字对人没有意义
                    sendJson(res, 413, { ok: false, error: `请求体超过 ${MAX_ACTION_BODY_BYTES / 1024}KB 上限` });
                    req.destroy();
                    return;
                }
                body += chunk;
            });
            req.on('end', async () => {
                if (bodyTooLarge)
                    return;
                try {
                    const payload = body ? JSON.parse(body) : {};
                    const cwd = payload.cwd || undefined;
                    const branch = typeof payload.branch === 'string' ? payload.branch.trim() : '';
                    if (!branch) {
                        sendJson(res, 400, { ok: false, error: '缺少目标分支名称' });
                        return;
                    }
                    const r = await executor.switchGitBranch(cwd, branch);
                    if (!r.ok) {
                        sendJson(res, 400, { ok: false, error: r.error });
                        return;
                    }
                    // 核心联动：切换分支成功后，当前工作区缓存立即失效，确保后续拉取新分支数据
                    cacheMap.clear();
                    sendJson(res, 200, {
                        ok: true,
                        currentBranch: r.currentBranch,
                        message: `已成功切换到分支 ${r.currentBranch}`,
                    });
                }
                catch (err) {
                    sendJson(res, 500, { ok: false, error: err?.message || '切换分支失败' });
                }
            });
        },
    });
    // 5. PR 在线详情与代码差异比对（在线代码审阅专用，单次往返聚合元数据、评论流与按文件切片的 Unified Diff）
    bindRoute({
        kind: 'exact',
        path: '/api/github/pr-detail',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const u = new URL(req.url || '', 'http://127.0.0.1');
                const number = Number(u.searchParams.get('number') || u.searchParams.get('prNumber'));
                const cwd = u.searchParams.get('cwd') || undefined;
                const repo = u.searchParams.get('repo') || undefined;
                const r = await executor.getPrDetail(cwd, number, repo);
                sendJson(res, r.ok ? 200 : 400, r);
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '读取 PR 详情异常' });
            }
        },
    });
    // 6. Issue 在线详情（正文 / 评论时间线 / 标签 / 里程碑 / 关联 PR）
    // 与 pr-detail 同构：GET 读语义、单次往返、参数白名单校验全部下沉到 executor。
    bindRoute({
        kind: 'exact',
        path: '/api/github/issue-detail',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const u = new URL(req.url || '', 'http://127.0.0.1');
                const number = Number(u.searchParams.get('number') || u.searchParams.get('issueNumber'));
                const cwd = u.searchParams.get('cwd') || undefined;
                const repo = u.searchParams.get('repo') || undefined;
                const r = await executor.getIssueDetail(cwd, number, repo);
                sendJson(res, r.ok ? 200 : 400, r);
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '读取 Issue 详情异常' });
            }
        },
    });
    // 6.1 Run 在线详情（run 元数据 + jobs/steps 树）。
    // 与 pr-detail / issue-detail 同构：GET 读语义、单次往返、参数白名单全部下沉到
    // executor（run_id 会被当作 `gh run view` 的位置参数，校验点只能有一处）。
    bindRoute({
        kind: 'exact',
        path: '/api/github/run-detail',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const u = new URL(req.url || '', 'http://127.0.0.1');
                const runId = u.searchParams.get('run_id') || u.searchParams.get('runId') || '';
                const cwd = u.searchParams.get('cwd') || undefined;
                const repo = u.searchParams.get('repo') || undefined;
                const r = await executor.getRunDetail(cwd, runId, repo);
                sendJson(res, r.ok ? 200 : 400, r);
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '读取 Run 详情异常' });
            }
        },
    });
    // 6.2 Run 失败日志摘要（按需拉取，慢链路独立成路由）。
    // 为什么不并进 run-detail：实测单次日志 4–40 秒且会被代理直接掐断，
    // 合并后弹窗首屏要等最慢的那条链路——结构数据明明已经到手却显示不出来。
    bindRoute({
        kind: 'exact',
        path: '/api/github/run-logs',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const u = new URL(req.url || '', 'http://127.0.0.1');
                const runId = u.searchParams.get('run_id') || u.searchParams.get('runId') || '';
                const cwd = u.searchParams.get('cwd') || undefined;
                const repo = u.searchParams.get('repo') || undefined;
                // 兼容 `job_id=1&job_id=2` 与 `job_id=1,2` 两种写法（上限由 executor 兜底）
                const jobIds = u.searchParams
                    .getAll('job_id')
                    .flatMap((v) => String(v).split(','))
                    .map((v) => v.trim())
                    .filter(Boolean);
                const r = await executor.getRunLogExcerpts(cwd, runId, jobIds, repo);
                sendJson(res, r.ok ? 200 : 400, r);
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '读取 Run 失败日志异常' });
            }
        },
    });
    // 7. 本地 Git 元数据定向监听（专供右侧栏开启「本地 Git 改动实时感知」时长轮询）
    // 严格安全纪律：只针对 .git/index 与 .git/HEAD 实施定向非递归监听，严禁监听源码目录防句柄耗尽；
    // 800ms 防抖合并；连接断开时自动关闭 watcher 释放系统资源（委托给底层 git-watcher 服务）。
    bindRoute({
        kind: 'exact',
        path: '/api/github/git-watch',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            const url = new URL(req.url || '', 'http://127.0.0.1');
            const target = await resolveLocalTarget(url);
            if (target.error) {
                sendJson(res, 400, { ok: false, error: target.error });
                return;
            }
            const cwd = target.root;
            if (!hasGitDir(cwd)) {
                sendJson(res, 400, { ok: false, error: '非 Git 仓库，无需监听' });
                return;
            }
            let responded = false;
            try {
                const stop = watchGitMetadata(cwd, (event) => {
                    if (responded)
                        return;
                    responded = true;
                    sendJson(res, 200, { ok: true, ...event });
                });
                req.on('close', () => {
                    if (!responded) {
                        responded = true;
                        stop();
                    }
                });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '建立监听失败' });
            }
        },
    });
    // 8. 纯本地 Git 状态毫秒级轻量查询（专供工作区改动时的局部定向刷新）
    // 严格安全与性能纪律：
    // 1. 动静解耦：仅执行本地 getLocalGitStatus、getGitCommitLog 与 getGitBranches；
    // 2. 100% 零网络调用、零远端 GitHub API 请求、零 Token 额度消耗，耗时仅 5~10ms；
    // 3. 彻底与 PR/Issue/Run 远端数据解耦，切断因修改本地文件误触发远端全量网络风暴与超时报错的恶性循环。
    bindRoute({
        kind: 'exact',
        path: '/api/github/local-git-status',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            const url = new URL(req.url || '', 'http://127.0.0.1');
            const target = await resolveLocalTarget(url);
            if (target.error) {
                sendJson(res, 400, { ok: false, error: target.error });
                return;
            }
            const cwd = target.root;
            if (!hasGitDir(cwd)) {
                sendJson(res, 400, { ok: false, error: '非 Git 仓库，无法获取本地 Git 状态' });
                return;
            }
            try {
                const gitStatus = await executor.getLocalGitStatus(cwd).catch(() => null);
                const commitLog = await executor
                    .getGitCommitLog(cwd, gitStatus ? gitStatus.hasUpstream : false)
                    .catch(() => null);
                const branches = await executor.getGitBranches(cwd).catch(() => null);
                // 同步就地更新内存缓存中的本地元数据，保证后续全量请求也能自然拿到最新的本地状态
                const cached = cacheMap.getFallback(cwd) || cacheMap.get(cwd, Date.now());
                if (cached) {
                    if (gitStatus)
                        cached.gitStatus = gitStatus;
                    if (commitLog)
                        cached.commitLog = commitLog;
                    if (branches)
                        cached.branches = branches;
                }
                sendJson(res, 200, {
                    ok: true,
                    data: {
                        gitStatus,
                        commitLog,
                        branches,
                    },
                    cwd,
                });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '获取本地 Git 状态失败' });
            }
        },
    });
    // 9. 单个未提交文件的 Git Diff 差异查询（供右侧栏 FileDiffModal 调用）
    bindRoute({
        kind: 'exact',
        path: '/api/github/file-diff',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const url = new URL(req.url || '', 'http://127.0.0.1');
                const file = url.searchParams.get('file');
                if (!file || !file.trim()) {
                    sendJson(res, 400, { ok: false, error: '缺少必需的 file 参数' });
                    return;
                }
                const target = await resolveLocalTarget(url);
                if (target.error) {
                    sendJson(res, 400, { ok: false, error: target.error });
                    return;
                }
                const resolvedCwd = target.root;
                if (!hasGitDir(resolvedCwd) || !isRegisteredWorktree(resolvedCwd)) {
                    sendJson(res, 400, { ok: false, error: '当前工作区不是 Git 仓库，或该路径不属于任何已注册工作区' });
                    return;
                }
                const diffResult = await executor.getFileDiff(resolvedCwd, file.trim());
                if (!diffResult.ok) {
                    sendJson(res, 400, { ok: false, error: diffResult.error || '获取文件差异失败' });
                    return;
                }
                sendJson(res, 200, { ok: true, data: diffResult });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '获取文件差异失败' });
            }
        },
    });
    // 10. 单次提交的完整补丁（提交详情弹窗点某个文件后，前端按 `diff --git` 切段预览）
    // 与 file-diff 的分工：那条读「工作区未提交改动」，这条读「历史某次提交」，
    // 两者都只读、都走同一套 cwd 解析 + hasGitDir 前置门禁。
    bindRoute({
        kind: 'exact',
        path: '/api/github/commit-diff',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const url = new URL(req.url || '', 'http://127.0.0.1');
                const sha = url.searchParams.get('sha');
                if (!sha || !sha.trim()) {
                    sendJson(res, 400, { ok: false, error: '缺少必需的 sha 参数' });
                    return;
                }
                const target = await resolveLocalTarget(url);
                if (target.error) {
                    sendJson(res, 400, { ok: false, error: target.error });
                    return;
                }
                const resolvedCwd = target.root;
                if (!hasGitDir(resolvedCwd) || !isRegisteredWorktree(resolvedCwd)) {
                    sendJson(res, 400, { ok: false, error: '当前工作区不是 Git 仓库，或该路径不属于任何已注册工作区' });
                    return;
                }
                const diffResult = await executor.getCommitDiff(resolvedCwd, sha.trim());
                if (!diffResult.ok) {
                    sendJson(res, 400, { ok: false, error: diffResult.error || '获取提交补丁失败' });
                    return;
                }
                sendJson(res, 200, { ok: true, data: diffResult });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '获取提交补丁失败' });
            }
        },
    });
    // 11. 本地未提交文件列表轻量流式分页查询（供右侧栏滑动加载调用）
    bindRoute({
        kind: 'exact',
        path: '/api/github/uncommitted-files',
        handler: async (req, res) => {
            if (req.method !== 'GET') {
                sendJson(res, 405, { ok: false, message: '仅支持 GET 请求' });
                return;
            }
            try {
                const url = new URL(req.url || '', 'http://127.0.0.1');
                const limit = Math.min(Math.max(1, Number(url.searchParams.get('limit')) || 15), 100);
                const skip = Math.max(0, Number(url.searchParams.get('skip')) || 0);
                const target = await resolveLocalTarget(url);
                if (target.error) {
                    sendJson(res, 400, { ok: false, error: target.error });
                    return;
                }
                const resolvedCwd = target.root;
                if (!hasGitDir(resolvedCwd) || !isRegisteredWorktree(resolvedCwd)) {
                    sendJson(res, 400, { ok: false, error: '当前工作区不是 Git 仓库，或该路径不属于任何已注册工作区' });
                    return;
                }
                const result = await executor.getUncommittedFiles(resolvedCwd, limit, skip);
                sendJson(res, 200, { ok: true, data: result });
            }
            catch (err) {
                sendJson(res, 500, { ok: false, error: err?.message || '获取未提交文件列表失败' });
            }
        },
    });
}
