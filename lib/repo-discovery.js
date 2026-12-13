import fs from 'node:fs';
import path from 'node:path';
/**
 * 容器工作区（父目录）下的本地仓库发现。
 *
 * 为什么单独成模块：`workspace.ts` 的 `hasGitDir()` 只回答「这个目录自身是不是仓库根」，
 * 执行入口必须继续按它严格判定（放宽会让 gh/git 直接 fatal）。而「这个目录下有哪些仓库」
 * 是另一个问题，两者的预算、缓存与失败语义都不同，混在一起就会把发现逻辑的宽松面
 * 传染给执行路径。
 */
/** 扫描深度上限：覆盖 `组/仓库` 一层编排；再深就该把那层单独注册成工作区 */
const MAX_DEPTH = 3;
/** 单容器返回的工作树上限：超过后不再声称「找全了」 */
const MAX_REPOS = 24;
/** 单容器考察目录上限：防止「一个仓库都没有但目录无限大」把扫描拖死 */
const MAX_DIRS = 500;
/** 本地 git 探测并发：与概览路由的 WORKSPACE_PROBE_CONCURRENCY 同口径（libuv 默认 4 线程） */
const PROBE_CONCURRENCY = 3;
/** 单次扫描软预算：到期停止派发新任务，返回已得结果 */
const SOFT_BUDGET_MS = 3_000;
/** 发现缓存 TTL：首屏会被反复拉取，但仓库增减是低频事件 */
const CACHE_TTL_MS = 30_000;
/**
 * 噪音目录黑名单。
 *
 * `node_modules` 不是凑数：里面真会出现 `.git`，一个就能骗走一个工作树名额，
 * 而且那种仓库不是用户的工作单元。
 */
const SKIP_DIRS = new Set([
    '.git', 'node_modules', 'dist', 'build', 'out', '.cache', '.next',
    'target', 'venv', '.venv', '__pycache__', 'Pods', 'vendor', '.gradle', 'bin', 'obj',
]);
function hasGitMarker(dir) {
    try {
        return fs.existsSync(path.join(dir, '.git'));
    }
    catch {
        return false;
    }
}
function isDirectory(dir) {
    try {
        return fs.statSync(dir).isDirectory();
    }
    catch {
        return false;
    }
}
/** 相对路径统一用 /：它会跨进程/跨端传递，Windows 的反斜杠会让同一仓库出现两种写法 */
function toRelPosix(from, to) {
    const rel = path.relative(from, to);
    return rel ? rel.split(path.sep).join('/') : '.';
}
/** 取 realpath；失败时退回 normalized 绝对路径（不因此丢掉整个候选） */
function canonical(p) {
    try {
        return fs.realpathSync.native(p);
    }
    catch {
        return path.resolve(p);
    }
}
/**
 * 同步校验一个候选工作树根，返回规范化绝对路径。
 *
 * 为什么必须校验而不是「.git 存在就行」：`.git` 可能是损坏的 gitfile、指向别处的
 * 链接，或者干脆是用户手搓的空目录。未验证的候选绝不能成为执行目标。
 */
export function verifyRepoRoot(containerRoot, relativePath) {
    const rawRelative = String(relativePath ?? '').trim();
    if (!rawRelative)
        throw new Error('缺少 local_repo（工作区内的仓库相对路径）');
    if (path.isAbsolute(rawRelative) || /^[A-Za-z]:/.test(rawRelative)) {
        throw new Error(`local_repo 必须是工作区内的相对路径，不接受绝对路径：${rawRelative}`);
    }
    const candidate = path.resolve(containerRoot, rawRelative);
    const rel = path.relative(containerRoot, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
        throw new Error(`local_repo 越出当前工作区：${rawRelative}`);
    }
    const real = canonical(candidate);
    if (real !== canonical(containerRoot)) {
        const relReal = path.relative(canonical(containerRoot), real);
        if (relReal.startsWith('..') || path.isAbsolute(relReal)) {
            throw new Error(`local_repo 指向工作区之外（可能是符号链接）：${rawRelative}`);
        }
    }
    if (!isDirectory(real))
        throw new Error(`local_repo 不是目录：${rawRelative}`);
    if (!hasGitMarker(real))
        throw new Error(`local_repo 不是 Git 仓库根：${rawRelative}`);
    return real;
}
export class RepoDiscovery {
    executor;
    options;
    cache = new Map();
    inflight = new Map();
    constructor(executor, options = {}) {
        this.executor = executor;
        this.options = options;
    }
    get ttlMs() {
        return this.options.ttlMs ?? CACHE_TTL_MS;
    }
    get budgetMs() {
        return this.options.budgetMs ?? SOFT_BUDGET_MS;
    }
    clear() {
        this.cache.clear();
        this.inflight.clear();
    }
    /** 丢掉某个容器（含其后代）的缓存：显式刷新与工作区变化后调用 */
    invalidate(root) {
        this.cache.delete(root);
        this.inflight.delete(root);
    }
    /**
     * 发现容器下的本地工作树。
     *
     * @param root 容器根（会话工作区目录）
     * @param opts.force 跳过缓存
     * @param opts.signal 取消信号：到期即停止派发新探测并返回已得结果
     */
    async discover(root, opts = {}) {
        const canonicalRoot = canonical(root);
        if (!isDirectory(canonicalRoot)) {
            return { complete: false, reasons: [`工作区目录不存在：${root}`], repositories: [], scannedDirs: 0 };
        }
        const now = Date.now();
        if (!opts.force) {
            const hit = this.cache.get(canonicalRoot);
            if (hit && now - hit.at < this.ttlMs)
                return hit.scan;
            const running = this.inflight.get(canonicalRoot);
            if (running)
                return running;
        }
        const task = this.runScan(canonicalRoot, opts).then((scan) => {
            /*
             * 只缓存「完整」的扫描结果。
             *
             * 为什么：超时/预算用尽得到的部分结果，一旦被缓存 30 秒，用户点刷新也还是那份
             * 残缺清单——看起来像「仓库真的只有这几个」。不完整结果每次重算，代价是慢，
             * 但语义诚实。
             */
            if (scan.complete)
                this.cache.set(canonicalRoot, { at: Date.now(), scan });
            this.inflight.delete(canonicalRoot);
            return scan;
        }).catch((err) => {
            this.inflight.delete(canonicalRoot);
            throw err;
        });
        this.inflight.set(canonicalRoot, task);
        return task;
    }
    async runScan(root, opts) {
        const reasons = [];
        const deadline = opts.deadline ?? Date.now() + this.budgetMs;
        let scannedDirs = 0;
        const expired = () => {
            if (opts.signal?.aborted)
                return true;
            return Date.now() >= deadline;
        };
        // 自身已是仓库根：保留单仓库行为，不向下展开（避免把包管理器内部仓库列出来）
        if (hasGitMarker(root)) {
            const self = await this.describe(root, root, opts.signal);
            if (self) {
                return { complete: true, reasons, repositories: [self], scannedDirs: 1 };
            }
            reasons.push('当前工作区有 .git 标记但无法验证为有效工作树，已跳过自动识别');
        }
        const found = [];
        const seen = new Set();
        let frontier = [{ dir: root, depth: 0 }];
        let truncatedByRepos = false;
        let truncatedByDirs = false;
        while (frontier.length > 0) {
            const next = [];
            for (const item of frontier) {
                if (expired()) {
                    reasons.push('本地仓库发现在时间预算内未完成');
                    frontier = [];
                    break;
                }
                if (scannedDirs >= MAX_DIRS) {
                    truncatedByDirs = true;
                    frontier = [];
                    break;
                }
                scannedDirs++;
                let entries;
                try {
                    entries = fs.readdirSync(item.dir, { withFileTypes: true });
                }
                catch (err) {
                    reasons.push(`无法读取目录 ${item.dir}：${err?.code || err?.message || '未知错误'}`);
                    continue;
                }
                entries.sort((a, b) => a.name.localeCompare(b.name));
                for (const entry of entries) {
                    // 不跟随符号链接与目录联接：越界与环都由它挡掉
                    if (!entry.isDirectory())
                        continue;
                    if (SKIP_DIRS.has(entry.name))
                        continue;
                    const child = path.join(item.dir, entry.name);
                    if (hasGitMarker(child)) {
                        const real = canonical(child);
                        if (!seen.has(real)) {
                            if (found.length >= MAX_REPOS) {
                                truncatedByRepos = true;
                                break;
                            }
                            seen.add(real);
                            found.push({ root: real, relativePath: toRelPosix(root, child) });
                        }
                        // 命中即止：不再进入它的内部（子模块/嵌套仓库不是独立工作单元）
                        continue;
                    }
                    if (item.depth + 1 < MAX_DEPTH)
                        next.push({ dir: child, depth: item.depth + 1 });
                }
                if (truncatedByRepos)
                    break;
            }
            if (truncatedByRepos) {
                reasons.push(`本地仓库数达到上限（${MAX_REPOS}），可能仍有未列出的仓库`);
                break;
            }
            frontier = next;
        }
        if (truncatedByDirs)
            reasons.push(`目录考察数达到上限（${MAX_DIRS}），可能仍有未列出的仓库`);
        const repositories = [];
        const queue = [...found];
        const workers = Array.from({ length: Math.min(PROBE_CONCURRENCY, queue.length) }, async () => {
            for (;;) {
                const item = queue.shift();
                if (!item)
                    return;
                if (expired()) {
                    if (!reasons.includes('本地仓库发现在时间预算内未完成')) {
                        reasons.push('本地仓库发现在时间预算内未完成');
                    }
                    return;
                }
                const described = await this.describe(item.root, root, opts.signal, item.relativePath);
                if (described)
                    repositories.push(described);
            }
        });
        await Promise.all(workers);
        // 稳定排序：先按相对路径深度，再按名字，避免并发完成顺序影响渲染
        repositories.sort((a, b) => {
            const depth = a.relativePath.split(/[\\/]/).length - b.relativePath.split(/[\\/]/).length;
            if (depth !== 0)
                return depth;
            return a.relativePath.localeCompare(b.relativePath);
        });
        const complete = !truncatedByRepos && !truncatedByDirs && !reasons.some((r) => r.includes('时间预算'));
        return { complete, reasons, repositories, scannedDirs };
    }
    /** 单个工作树的描述：状态与远端身份都复用既有实现，不新增解析分支 */
    async describe(repoRoot, containerRoot, signal, relativePathOverride) {
        try {
            const info = this.executor.resolveGitDirInfo(repoRoot);
            if (!info)
                return null;
            const metadata = this.executor.getRepoIdentityFromLocal(repoRoot) || undefined;
            const gitStatus = (await this.executor.getLocalGitStatus(repoRoot, 3_000).catch(() => null)) || undefined;
            if (signal?.aborted)
                return null;
            return {
                root: repoRoot,
                relativePath: relativePathOverride ?? toRelPosix(containerRoot, repoRoot),
                repo: metadata?.nameWithOwner ?? null,
                branch: gitStatus?.branch ?? null,
                dirtyCount: gitStatus ? gitStatus.dirtyCount : null,
                ahead: gitStatus?.hasUpstream ? gitStatus.ahead : null,
                behind: gitStatus?.hasUpstream ? gitStatus.behind : null,
                ...(gitStatus ? { gitStatus } : {}),
                ...(metadata ? { metadata } : {}),
                ...(gitStatus ? {} : { error: '本地 Git 状态读取失败（git 不可用、超时或无权限）' }),
            };
        }
        catch (err) {
            return {
                root: repoRoot,
                relativePath: relativePathOverride ?? toRelPosix(containerRoot, repoRoot),
                repo: null,
                branch: null,
                dirtyCount: null,
                ahead: null,
                behind: null,
                error: err?.message || '本地仓库信息读取失败',
            };
        }
    }
}
