import path from 'node:path';
import fs from 'node:fs';
import { verifyRepoRoot } from './repo-discovery.js';
import { mapLimit } from './workspace.js';
/**
 * 需要真实工作树才能执行的动作。
 *
 * 只有这些才允许把 git 执行目录切到子仓库；其余动作一旦也换目录，用户相对
 * 会话工作区写下的 `body_file` / 附件 / 资产路径就会换基准（读错同名文件）。
 */
const WORKTREE_ACTIONS = {
    github_pr: ['checkout', 'create', 'status'],
    github_issue: ['develop'],
    github_task: ['prepare_release'],
};
/** 纯远端动作：即使容器里有多个仓库也不需要选本地副本 */
function needsWorktree(toolName, action) {
    return (WORKTREE_ACTIONS[toolName] || []).includes(action);
}
function candidatesText(candidates) {
    if (candidates.length === 0)
        return '（当前工作区内没有发现 Git 仓库）';
    return candidates
        .map((c) => {
        const remote = c.repo || '无 GitHub 远端';
        const branch = c.branch || '-';
        const dirty = c.dirtyCount === null ? '状态未知' : c.dirtyCount > 0 ? `${c.dirtyCount} 未提交` : '干净';
        return `- ${c.relativePath}（${remote} · ${branch} · ${dirty}）`;
    })
        .join('\n');
}
function ambiguousError(workspaceCwd, candidates, hint) {
    return (`无法确定目标仓库：当前工作区是容器目录（${workspaceCwd}）。\n${hint}\n\n` +
        `可用仓库：\n${candidatesText(candidates)}\n\n` +
        '请传 `local_repo`（上面的相对路径）指定本地仓库；纯远端操作可用 `repo` 指定 owner/name。' +
        '若无法从用户的话里判断，请调用 ask_user_question 让用户确认，不要猜测。');
}
/**
 * 会话级仓库作用域。
 *
 * 驾驶舱矩阵、右栏面板与 Agent 工具共用同一份发现结果，但**各自持有自己的选择**：
 * 面板选哪个仓库只影响面板显示，Agent 的目标只由本次调用的参数解析。
 */
export class RepoScope {
    executor;
    discovery;
    constructor(executor, discovery) {
        this.executor = executor;
        this.discovery = discovery;
    }
    clear() {
        this.discovery.clear();
    }
    /** 面板下拉用的候选清单（空容器、扫描不完整都正常返回，不抛） */
    async scanForPanel(cwd, opts = {}) {
        return this.discovery.discover(cwd, opts);
    }
    /**
     * 面板请求的目标解析（右栏端点唯一入口）。
     *
     * 与 `resolvePanel` 的区别只是返回形态：端点需要「一个可执行的绝对目录 + 远端身份」，
     * 而不是完整候选对象。解析规则完全复用同一套——**候选清单是唯一授权来源**，
     * 客户端不得自造工作区内的任意路径（第 4 层那种被扫描排除的目录也不行）。
     *
     * @param workspaceCwd 会话工作区目录（不是面板显示的仓库）
     * @param relativePath 候选里的相对路径；缺省时仅「完整清单恰好一个仓库」可用
     * @throws 目标不合法/有歧义时抛出可读错误（调用方转 400）
     */
    async resolvePanelRoot(workspaceCwd, relativePath) {
        const picked = await this.resolvePanel({ relativePath }, workspaceCwd);
        return { root: picked.root, repo: picked.repo, relativePath: picked.relativePath };
    }
    /**
     * 该路径是否属于某个已注册工作区（含其后代）。
     *
     * 为什么要有这道门：右栏端点的 `cwd` 由前端传入，历史上只靠 `hasGitDir` 兜底，
     * 等价于「本机任意带 .git 的目录都可被探测」。收紧到注册工作区范围内之后，
     * 子仓库选择仍然可用（它必然在工作区之下），跨工作区/越界读取被拒。
     */
    isWithinKnownWorkspace(target, workspaces) {
        const normalize = (p) => {
            try {
                return fs.realpathSync.native(p);
            }
            catch {
                return path.resolve(p);
            }
        };
        const real = normalize(target);
        for (const ws of workspaces) {
            if (!ws.path)
                continue;
            const base = normalize(ws.path);
            if (real === base)
                return true;
            const rel = path.relative(base, real);
            if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
                return true;
        }
        return false;
    }
    /** 供工具层使用：当前会话工作区的仓库清单（有界摘要，不含绝对主目录之外的信息） */
    async listLocal(execContext) {
        const scope = this.executor.resolveExecScope(execContext);
        return this.discovery.discover(scope.cwd, { signal: execContext?.signal });
    }
    /** 面板选仓：把用户点选的相对路径变成已验证的工作树 */
    async resolvePanel(input, workspaceCwd) {
        const root = workspaceCwd;
        // 工作区自身就是仓库根：面板不提供子仓库选择
        const selfInfo = this.executor.resolveGitDirInfo(root);
        if (selfInfo) {
            const scan = await this.discovery.discover(root);
            const self = scan.repositories.find((r) => r.relativePath === '.');
            if (self)
                return self;
            throw new Error('当前工作区是 Git 仓库，但读取其状态失败');
        }
        const scan = await this.discovery.discover(root);
        const requested = typeof input.relativePath === 'string' ? input.relativePath.trim() : '';
        if (requested) {
            const hit = scan.repositories.find((r) => r.relativePath === requested);
            if (!hit) {
                // 兜底：允许传即时候选外的路径？不允许——必须来自本次发现结果
                throw new Error(`指定的仓库不在当前工作区的候选清单内：${requested}\n${candidatesText(scan.repositories)}`);
            }
            verifyRepoRoot(root, requested);
            return hit;
        }
        if (scan.complete && scan.repositories.length === 1)
            return scan.repositories[0];
        throw new Error(`当前工作区是容器目录，请先选择一个仓库。\n${candidatesText(scan.repositories)}`);
    }
    /**
     * 为一次工具调用确定目标。
     *
     * @returns 目标，或可直接回给模型的错误文案（含候选）
     */
    async bindForCall(exec) {
        const name = typeof exec?.name === 'string' ? exec.name : '';
        if (!name.startsWith('github_'))
            return {};
        const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
        const action = typeof args.action === 'string' ? args.action : '';
        const scope = this.executor.resolveExecScope(exec);
        const workspaceCwd = scope.cwd;
        const explicitRepo = typeof args.repo === 'string' ? args.repo.trim() : '';
        const explicitLocal = typeof args.local_repo === 'string' ? args.local_repo.trim() : '';
        // 1) 工作区自身就是仓库根：与今天完全一致
        if (this.executor.resolveGitDirInfo(workspaceCwd)) {
            const identity = this.executor.getRepoIdentityFromLocal(workspaceCwd)?.nameWithOwner;
            return {
                target: {
                    workspaceCwd,
                    repoRoot: workspaceCwd,
                    relativePath: '.',
                    ...(explicitRepo || identity ? { remoteRepo: explicitRepo || identity } : {}),
                    source: 'worktree',
                },
            };
        }
        /*
         * 只有「真正需要本地工作树」的调用才进入严格解析。
         *
         * 为什么不能把 `isWrite` 也算进来：`github_api` 的写判定是 `*`（任意端点都可能写），
         * 但它**根本没有 `repo` 参数**——端点自带 owner/repo。`github_help` / `github_status`
         * 这类无仓库语义的调用同理。把它们卷进「必须证明目标」的分支，等于在父目录工作区里
         * 直接废掉这几个工具（实测：`github_api POST` 被拒）。
         *
         * 写操作的安全性由两层保证：
         * 1. 需要工作树的写（检出 / 开发分支 / 准备发版）走严格解析，歧义即拒绝；
         * 2. 纯远端写仍要求调用方给 `repo`——没给时工具自身的「未能自动识别仓库」会硬失败，
         *    同样不会猜测（只是错误由工具层给出，比在这里拦更贴近各自语义）。
         */
        const strict = needsWorktree(name, action) || Boolean(explicitLocal);
        if (!strict) {
            // 2) 纯远端动作：不强制扫描，避免为一次 `pr list` 拖慢首屏
            const identity = this.executor.getRepoIdentityFromLocal(workspaceCwd)?.nameWithOwner;
            return {
                target: {
                    workspaceCwd,
                    ...(explicitRepo || identity ? { remoteRepo: explicitRepo || identity } : {}),
                    source: 'explicit-remote',
                },
            };
        }
        const scan = await this.discovery.discover(workspaceCwd, { signal: exec?.signal });
        // 3) 显式 local_repo：必须在候选内，且重新校验工作树
        if (explicitLocal) {
            const hit = scan.repositories.find((r) => r.relativePath === explicitLocal);
            if (!hit) {
                return { error: ambiguousError(workspaceCwd, scan.repositories, `指定的 local_repo 不在当前工作区候选内：${explicitLocal}`) };
            }
            try {
                verifyRepoRoot(workspaceCwd, explicitLocal);
            }
            catch (err) {
                return { error: err?.message || `local_repo 无效：${explicitLocal}` };
            }
            if (explicitRepo && hit.repo && hit.repo.toLowerCase() !== explicitRepo.toLowerCase()) {
                return {
                    error: `repo 与 local_repo 不一致：local_repo「${explicitLocal}」关联的是 ${hit.repo}，` +
                        `而 repo 传的是 ${explicitRepo}。请只保留正确的一个，或同时改成一致的值。`,
                };
            }
            return {
                target: {
                    workspaceCwd,
                    repoRoot: hit.root,
                    relativePath: hit.relativePath,
                    ...(explicitRepo || hit.repo ? { remoteRepo: explicitRepo || hit.repo || undefined } : {}),
                    source: 'local-repo',
                },
            };
        }
        // 4) 只给了 repo：在候选里找唯一匹配的本地副本
        if (explicitRepo) {
            const matches = scan.repositories.filter((r) => (r.repo || '').toLowerCase() === explicitRepo.toLowerCase());
            if (matches.length === 1) {
                return {
                    target: {
                        workspaceCwd,
                        repoRoot: matches[0].root,
                        relativePath: matches[0].relativePath,
                        remoteRepo: matches[0].repo || explicitRepo,
                        source: 'worktree',
                    },
                };
            }
            if (matches.length > 1) {
                return {
                    error: ambiguousError(workspaceCwd, matches, `repo「${explicitRepo}」在工作区内对应多个本地副本，无法确定要在哪一份执行。`),
                };
            }
            /*
             * 走到这里只剩「需要本地工作树、但容器里没有这个 repo 的副本」。
             * 不能退化成远端查询：调用方要的是检出 / 开发分支 / 读本地 tag，
             * 换成一个没有工作树的目录执行只会得到 git 的 fatal。
             */
            return {
                error: ambiguousError(workspaceCwd, scan.repositories, `当前工作区内没有 repo「${explicitRepo}」对应的本地工作树，无法执行需要工作树的动作。`),
            };
        }
        // 5) 没有 repo / local_repo：完整清单里只有一个仓库时可用于只读定位
        if (scan.complete && scan.repositories.length === 1) {
            const only = scan.repositories[0];
            return {
                target: {
                    workspaceCwd,
                    repoRoot: only.root,
                    relativePath: only.relativePath,
                    ...(only.repo ? { remoteRepo: only.repo } : {}),
                    source: 'single-candidate',
                },
            };
        }
        return {
            error: ambiguousError(workspaceCwd, scan.repositories, scan.complete ? '当前工作区包含多个仓库。' : '本地仓库扫描未完成，无法安全确定唯一目标。'),
        };
    }
    /**
     * 驾驶舱矩阵：每个注册工作区一行，容器行附子仓库。
     *
     * 失败语义：单个工作区探测失败只影响它自己那一行，绝不把整块矩阵打成空。
     */
    async matrixFor(workspaces, opts = {}) {
        const targets = workspaces.filter((ws) => Boolean(ws.path));
        /*
         * 有界并发：每个容器工作区最多 3 个在途 git 探测，而矩阵可能同时列 5~10 个工作区。
         * 纯串行时「5 个容器 × 3 秒软预算」最坏能把首屏拖到 15 秒；无上限并发又会把
         * 进程全压进 libuv 默认 4 线程池。限 2 个工作区并行，配合发现器内部的 3 个探测名额，
         * 总在途不超过 6，与既有 `WORKSPACE_PROBE_CONCURRENCY` 同量级。
         */
        const concurrency = Math.max(1, Math.min(opts.concurrency ?? 2, 4));
        const items = await mapLimit(targets, concurrency, async (ws) => {
            try {
                return await this.describeWorkspace(ws, opts.signal);
            }
            catch (err) {
                // 单个工作区失败只影响自己那一行：矩阵整体仍要出来
                return {
                    id: ws.id,
                    title: ws.title || path.basename(ws.path),
                    path: ws.path,
                    hasGit: false,
                    sessionCount: ws.sessionIds?.length ?? 0,
                    kind: 'container',
                    subRepos: [],
                    scan: { complete: false, reasons: [err?.message || '工作区探测失败'], scannedDirs: 0, repositories: 0 },
                };
            }
        });
        return { items };
    }
    /** 单个注册工作区 → 矩阵行（自身是仓库 / 容器两种形态） */
    async describeWorkspace(ws, signal) {
        {
            const selfInfo = this.executor.resolveGitDirInfo(ws.path);
            if (selfInfo) {
                const gitStatus = await this.executor.getLocalGitStatus(ws.path).catch(() => null);
                const metadata = this.executor.getRepoIdentityFromLocal(ws.path) || undefined;
                return {
                    id: ws.id,
                    title: ws.title || path.basename(ws.path),
                    path: ws.path,
                    hasGit: true,
                    ...(metadata ? { repo: { ...metadata, associatedRepos: [] } } : {}),
                    sessionCount: ws.sessionIds?.length ?? 0,
                    ...(gitStatus ? { gitStatus } : {}),
                    kind: 'repo',
                };
            }
            const scan = await this.discovery.discover(ws.path, { signal });
            const subRepos = scan.repositories.map((r) => ({
                root: r.root,
                relativePath: r.relativePath,
                repo: r.repo,
                branch: r.branch,
                dirtyCount: r.dirtyCount,
                ahead: r.ahead,
                behind: r.behind,
                ...(r.gitStatus ? { gitStatus: r.gitStatus } : {}),
                ...(r.metadata ? { metadata: r.metadata } : {}),
                ...(r.error ? { error: r.error } : {}),
            }));
            return {
                id: ws.id,
                title: ws.title || path.basename(ws.path),
                path: ws.path,
                hasGit: false,
                sessionCount: ws.sessionIds?.length ?? 0,
                kind: 'container',
                subRepos,
                scan: {
                    complete: scan.complete,
                    reasons: scan.reasons,
                    scannedDirs: scan.scannedDirs,
                    repositories: scan.repositories.length,
                },
            };
        }
    }
}
