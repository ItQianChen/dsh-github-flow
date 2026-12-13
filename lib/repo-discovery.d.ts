import type { GhExecutor } from './executor.js';
import type { GitLocalStatus, RepoMetadata } from './types.js';
export interface LocalRepository {
    /** 规范化后的绝对工作树根 */
    root: string;
    /** 相对容器根的路径，自身为仓库时是 '.' */
    relativePath: string;
    /** 已确认的 GitHub 远端全名；未关联 GitHub 时为 null，不猜 */
    repo: string | null;
    branch: string | null;
    dirtyCount: number | null;
    ahead: number | null;
    behind: number | null;
    /** 本地 Git 状态（探测失败时缺席，绝不伪造「干净」） */
    gitStatus?: GitLocalStatus;
    /** 远端元数据（纯本地解析，不发网络） */
    metadata?: RepoMetadata;
    /** 根本身无法验证或状态读取失败时的原因 */
    error?: string;
}
export interface RepositoryScan {
    /** 仅表示「定义范围内的候选清单是否完整」；超时、预算、截断、漏扫一律为 false */
    complete: boolean;
    reasons: string[];
    repositories: LocalRepository[];
    scannedDirs: number;
}
/**
 * 同步校验一个候选工作树根，返回规范化绝对路径。
 *
 * 为什么必须校验而不是「.git 存在就行」：`.git` 可能是损坏的 gitfile、指向别处的
 * 链接，或者干脆是用户手搓的空目录。未验证的候选绝不能成为执行目标。
 */
export declare function verifyRepoRoot(containerRoot: string, relativePath: string): string;
export declare class RepoDiscovery {
    private readonly executor;
    private readonly options;
    private cache;
    private inflight;
    constructor(executor: GhExecutor, options?: {
        ttlMs?: number;
        budgetMs?: number;
    });
    private get ttlMs();
    private get budgetMs();
    clear(): void;
    /** 丢掉某个容器（含其后代）的缓存：显式刷新与工作区变化后调用 */
    invalidate(root: string): void;
    /**
     * 发现容器下的本地工作树。
     *
     * @param root 容器根（会话工作区目录）
     * @param opts.force 跳过缓存
     * @param opts.signal 取消信号：到期即停止派发新探测并返回已得结果
     */
    discover(root: string, opts?: {
        force?: boolean;
        signal?: AbortSignal;
        deadline?: number;
    }): Promise<RepositoryScan>;
    private runScan;
    /** 单个工作树的描述：状态与远端身份都复用既有实现，不新增解析分支 */
    private describe;
}
