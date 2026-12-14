import type { GhExecutor } from './executor.js';
import type { RepositoryScan, LocalRepository, RepoDiscovery } from './repo-discovery.js';
import type { RepoTarget } from './repo-context.js';
import type { WorkspaceMatrixItem, WorkspaceRecordLike } from './types.js';
export interface ResolvePanelInput {
    /** 用户点选的仓库相对路径；缺省时只在「完整清单恰好一个仓库」时自动选中 */
    relativePath?: string;
}
/**
 * 会话级仓库作用域。
 *
 * 驾驶舱矩阵、右栏面板与 Agent 工具共用同一份发现结果，但**各自持有自己的选择**：
 * 面板选哪个仓库只影响面板显示，Agent 的目标只由本次调用的参数解析。
 */
export declare class RepoScope {
    private readonly executor;
    private readonly discovery;
    constructor(executor: GhExecutor, discovery: RepoDiscovery);
    clear(): void;
    /** 面板下拉用的候选清单（空容器、扫描不完整都正常返回，不抛） */
    scanForPanel(cwd: string, opts?: {
        force?: boolean;
        signal?: AbortSignal;
    }): Promise<RepositoryScan>;
    /**
     * 面板请求的目标解析（右栏端点唯一入口）。
     *
     * 与 `resolvePanel` 的区别只是返回形态：端点需要「一个可执行的绝对目录 + 远端身份」，
     * 而不是完整候选对象。解析规则完全复用同一套——**候选清单是唯一授权来源**，
     * 客户端不得自造工作区内的任意路径（第 4 层那种被扫描排除的目录也不行）。
     *
     * @param workspaceCwd 会话工作区目录（不是面板显示的仓库）
     * @param relativePath 候选里的相对路径；缺省时仅「完整清单恰好一个仓库」可用
     * @throws 目标不合法或有歧义时由路由拒绝执行，不替换为最近工作区。
     */
    resolvePanelRoot(workspaceCwd: string, relativePath?: string): Promise<{
        root: string;
        repo: string | null;
        relativePath: string;
    }>;
    /**
     * 该路径是否属于某个已注册工作区（含其后代）。
     *
     * 为什么要有这道门：右栏端点的 `cwd` 由前端传入，历史上只靠 `hasGitDir` 兜底，
     * 等价于「本机任意带 .git 的目录都可被探测」。收紧到注册工作区范围内之后，
     * 子仓库选择仍然可用（它必然在工作区之下），跨工作区/越界读取被拒。
     */
    isWithinKnownWorkspace(target: string, workspaces: readonly WorkspaceRecordLike[]): boolean;
    /** 供工具层使用：当前会话工作区的仓库清单（有界摘要，不含绝对主目录之外的信息） */
    listLocal(execContext: any): Promise<RepositoryScan>;
    /** 面板选仓：把用户点选的相对路径变成已验证的工作树 */
    resolvePanel(input: ResolvePanelInput, workspaceCwd: string): Promise<LocalRepository>;
    /**
     * 为一次工具调用确定目标。
     *
     * @returns 目标，或可直接回给模型的错误文案（含候选）
     */
    bindForCall(exec: any): Promise<{
        target?: RepoTarget;
        error?: string;
    }>;
    /**
     * 驾驶舱矩阵：每个注册工作区一行，容器行附子仓库。
     *
     * 失败语义：单个工作区探测失败只影响它自己那一行，绝不把整块矩阵打成空。
     */
    matrixFor(workspaces: readonly WorkspaceRecordLike[], opts?: {
        signal?: AbortSignal;
        concurrency?: number;
    }): Promise<{
        items: WorkspaceMatrixItem[];
        error?: string;
    }>;
    /** 单个注册工作区 → 矩阵行（自身是仓库 / 容器两种形态） */
    private describeWorkspace;
}
