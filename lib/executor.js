import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findMostRecentWorkspacePath, findWorkspacePathBySession, hasGitDir } from './workspace.js';
import { currentAbortSignal, isAbortError, throwIfAborted, toAbortError } from './abort-context.js';
// 图片 URL 提取复用 Agent 工具链的同一份实现：弹窗只展示计数与外链，
// 但「哪些 URL 算图片」必须与 github_issue(view_images) 完全同源，否则
// 用户会看到「附件 2 张」却下载不到对应图片。
import { extractImageUrls } from './tools/image-utils.js';
// 子模块纯函数解耦导入并对外部 Re-export 保证 100% 向后兼容
import { parseGhVersion, compareGhVersions } from './executor/version-utils.js';
import { spawnWithStdin, safeSlice, cutByUtf8Bytes, truncateOutput } from './executor/process-utils.js';
import { buildPrReviewPayload, foldCommentsIntoBody, isLineCommentRejected } from './executor/pr-review.js';
import { parseGitStatusOutput, parseGitLogLines, parseGitBranchLines, parseUncommittedDiff, parseGitStatText, parseRemoteUrls, parseGitConfig, resolveRemoteTarget, parseGithubUrl, parseRemoteHost, classifyRepoLayout, pickGithubRemote, splitUnifiedDiff, } from './executor/git-parser.js';
import { getPlatformInstallGuide, getGhUpgradeHint } from './executor/platform-guide.js';
import { buildPlainFailureExcerpt, interpretRunLogError } from './executor/run-log.js';
import { classifyGhError, describeDeterministicError, isRetryableError, permissionRemedy, isPermissionError } from './executor/error-classifier.js';
export { parseGhVersion, compareGhVersions, spawnWithStdin, safeSlice, cutByUtf8Bytes, truncateOutput, parseGitStatusOutput, parseGitLogLines, parseGitBranchLines, parseUncommittedDiff, parseGitStatText, parseRemoteUrls, parseGitConfig, resolveRemoteTarget, parseGithubUrl, parseRemoteHost, classifyRepoLayout, pickGithubRemote, splitUnifiedDiff, getPlatformInstallGuide, getGhUpgradeHint, classifyGhError, describeDeterministicError, isRetryableError, permissionRemedy, isPermissionError, };
const execFileAsync = promisify(execFile);
/**
 * `gh repo view` 的字段集。
 *
 * 为什么必须集中一处：同一份字段列表此前在 getRepoMetadata 里重复了两遍，
 * 补字段时漏改一处就会出现「在线路径有 isFork、兜底路径没有」的不一致。
 *
 * 字段取舍：
 *   - parent 只返回骨架（id/name/owner.login），不含 stargazerCount
 *     ——`--json` 不支持嵌套子字段（实测 `Unknown JSON field: "parent.stargazerCount"`）
 *   - viewerPermission 是只读仓库的写操作前置拦截依据
 */
const REPO_VIEW_FIELDS = 'nameWithOwner,name,owner,defaultBranchRef,description,isPrivate,url,stargazerCount,forkCount,isFork,parent,viewerPermission';
/**
 * `gh issue view --json` 的完整字段集（gh 2.96.0 实测的合法全集子集）。
 *
 * 为什么集中一处：同一份字段列表要被「常规调用」与「降级重试」两处消费，
 * 散落成字面量必然漂移。字段取舍全部基于实测响应形态：
 *   - `closedByPullRequestsReferences` 节点只有 id/number/repository/url，
 *     不含 title/state，UI 因此只渲染编号链接；
 *   - `milestone` 形态为 {number,title,description,dueOn}，没有 state；
 *   - `subIssuesSummary` 为 {completed,percentCompleted,total}。
 */
const ISSUE_DETAIL_FULL_FIELDS = 'number,title,state,stateReason,author,createdAt,updatedAt,closedAt,url,body,labels,assignees,milestone,isPinned,issueType,comments,closedByPullRequestsReferences,subIssuesSummary';
/**
 * Issue 详情的降级字段集。
 *
 * 为什么需要：老版本 gh 遇到未知 JSON 字段会**整体失败**（实测
 * `gh issue view --json bogusField` → `Unknown JSON field: "bogusField"`）。
 * 这里只保留长期稳定、几乎不可能被移除的字段，保证低版本宿主仍能看到
 * 正文与评论时间线——缺失的里程碑/关联 PR 只是少几个装饰位，不致命。
 */
const ISSUE_DETAIL_BASE_FIELDS = 'number,title,state,author,createdAt,updatedAt,url,body,labels,assignees,milestone,comments';
/**
 * `gh run view --json` 的完整字段集（gh 2.96.0 实测合法全集）。
 *
 * `jobs` 的值是一个树：job{ databaseId,name,status,conclusion,startedAt,
 * completedAt,url,steps[] }，step{ number,name,status,conclusion,startedAt,
 * completedAt }。**step 没有 url**，所以 UI 只能给到 job 级外链。
 * `attempt` 供「第 N 次重跑」显示；`displayTitle` 在 workflow 名称之外给出
 * 这次运行的业务描述（PR 标题/提交信息）。
 */
const RUN_DETAIL_FULL_FIELDS = 'attempt,conclusion,createdAt,databaseId,displayTitle,event,headBranch,headSha,jobs,name,number,startedAt,status,updatedAt,url,workflowDatabaseId,workflowName';
/**
 * Run 详情的降级字段集（老 gh 遇未知字段会整体失败，与 issue 详情同一处置）。
 *
 * 只保留 jobs 这一棵不可替代的树 + 少量基础元数据：缺了 attempt/displayTitle
 * 只是少两个装饰位，缺了 jobs 这个功能就不存在了。
 */
const RUN_DETAIL_BASE_FIELDS = 'databaseId,name,status,conclusion,jobs,url,createdAt';
/** 单次按需拉日志的 job 上限：矩阵构建下几十个失败 job 不再是「一次点击」能承受的量 */
const RUN_LOG_MAX_JOBS = 3;
/** 日志摘要的字符预算：不进程模型上下文，只进浏览器 DOM，但仍要防几万字拖卡渲染 */
const RUN_LOG_BUDGET_CHARS = 120_000;
/**
 * 单次日志请求的总时间预算（毫秒）。
 *
 * 为什么不是「每个 job 60s，有 3 个就 180s」：这条链路挂在 HTTP 路由上，宿主
 * WebServer 是整个 GUI 共享的。一次点击把连接占住三分钟，等于把面板卡死。
 * 超预算的 job 会进 errors[]（可单独重试），用户能在 90s 内拿到已拉到的部分。
 */
const RUN_LOG_TOTAL_BUDGET_MS = 90_000;
/**
 * 把 `gh repo view --json` 的原始结果映射为 RepoMetadata。
 *
 * 抽出的理由：同一段映射原先在 getRepoMetadata 里写了两遍（上下文探测 + 精确探测），
 * 逐字符相同。补 3 个字段要改两处，必然漂移。
 *
 * @param fallbackNameWithOwner d.nameWithOwner 缺失时的兜底（离线解析结果）
 */
function mapRepoMetadata(d, fallbackNameWithOwner) {
    const nameWithOwner = d?.nameWithOwner || fallbackNameWithOwner || '';
    const meta = {
        nameWithOwner,
        name: d?.name || '',
        owner: d?.owner?.login || '',
        defaultBranch: d?.defaultBranchRef?.name || 'main',
        description: d?.description || '',
        isPrivate: Boolean(d?.isPrivate),
        url: d?.url || `https://github.com/${nameWithOwner}`,
        stargazerCount: typeof d?.stargazerCount === 'number' ? d.stargazerCount : 0,
        forkCount: typeof d?.forkCount === 'number' ? d.forkCount : 0,
    };
    if (typeof d?.isFork === 'boolean')
        meta.isFork = d.isFork;
    // parent 的 nameWithOwner 需自行拼接：gh 只给 {name, owner:{login}}
    const parentOwner = d?.parent?.owner?.login;
    const parentName = d?.parent?.name;
    if (typeof d?.isFork === 'boolean' && d.isFork && typeof parentOwner === 'string' && typeof parentName === 'string') {
        const parentFull = `${parentOwner}/${parentName}`;
        meta.parent = { nameWithOwner: parentFull, url: `https://github.com/${parentFull}` };
    }
    // 只接受已知档位，未知值一律不带——避免把陌生的 gh 新档位当成可写权限
    const perm = typeof d?.viewerPermission === 'string' ? d.viewerPermission.toUpperCase() : '';
    if (perm === 'ADMIN' || perm === 'MAINTAIN' || perm === 'WRITE' || perm === 'TRIAGE' || perm === 'READ') {
        meta.viewerPermission = perm;
    }
    return meta;
}
/** 认证状态缓存时长。用户手动 `gh auth login/logout` 后最多 30 秒内面板才会反映，属可接受代价 */
const AUTH_CACHE_TTL_MS = 30_000;
/** gh 版本缓存时长。与 authCache 同哲学：gh 升级是分钟级低频事件，30 秒陈旧窗口无实际影响 */
const GH_VERSION_CACHE_TTL_MS = 30_000;
export class GhExecutor {
    ghPath;
    defaultTimeoutMs;
    maxOutputChars;
    /** UTF-8 字节口径的硬上限；未配置时按 maxOutputChars × 4 推导（覆盖 CJK 3 字节与 emoji 4 字节） */
    maxOutputBytes;
    /**
     * 累计 gh 子进程调用次数（只增不清零，`run()` 每次 +1）。
     *
     * 为什么需要：任务原语（github_task）要如实汇报 `cost.ghCalls`，
     * 而「原语是否真的比手动串步骤省钱」是这个能力存在的唯一判据。
     * 消费方用「调用前快照 → 调用后求差」的方式取区间计数。
     */
    ghCalls = 0;
    /**
     * 列表类查询的默认条数上限。
     * 为什么挂在 executor 而不是给每个工具工厂加 config 参数：executor 是全部
     * 工具共享的依赖注入点，配置语义本就属于「执行层默认值」；工厂签名零改动，
     * 且热更新路径 updateConfig 能同步刷新。工具内以 `?? 20` 兜底保证旧配置兼容。
     */
    defaultListLimit;
    /**
     * 是否注入 AI_AGENT='dsh'（gh 官方 agent 识别信号，默认 true）。
     * 挂在 executor 而非工具参数：注入点是「每次 gh 子进程拉起」这一全局咽喉，
     * 与 GH_NO_UPDATE_NOTIFIER/NO_COLOR 同级，语义上属于执行层默认值。
     */
    agentEnvInjection;
    /**
     * 代理管理器引用（可选依赖）。
     * 注入后每次 gh 子进程拉起都会合并代理环境变量——这是「工具调用 + Web 页面数据
     * 全部走代理」的唯一咽喉（两条链路共用本 executor）。未注入时零干预，
     * gh 自然继承宿主系统环境变量（系统级代理或直连），即「默认走系统设置」语义。
     */
    proxyManager;
    /**
     * 仓库作用域（可选注入）。
     *
     * 为什么挂在 executor：`github_repo(list_local)` 与容器态目标解析都需要同一份发现结果，
     * 而工具工厂只拿得到 executor。未注入时（纯单测、旧调用方）相关能力整体降级为
     * 「当前工作区自身就是一个仓库」，行为与历史版本一致。
     */
    repoScope;
    /** 认证状态缓存。`gh auth status` 实测 5.4 秒，而它位于全局驾驶舱关键路径的最前面 */
    authCache = null;
    /**
     * gh 版本号缓存。只缓存成功解析值（authCache 哲学：不确定结果不缓存）——
     * 探测失败/未安装时不落缓存，用户装好 gh 后下一次探测立即生效。
     */
    ghVersionCache = null;
    constructor(config = {}) {
        this.ghPath = config.ghPath || 'gh';
        this.defaultTimeoutMs = config.defaultTimeoutMs || 30_000;
        this.maxOutputChars = config.maxOutputChars || 24_000;
        this.maxOutputBytes = config.maxOutputBytes || this.maxOutputChars * 4;
        this.defaultListLimit = config.defaultListLimit || 20;
        this.agentEnvInjection = config.agentEnvInjection !== false;
    }
    updateConfig(config = {}) {
        if (config.ghPath)
            this.ghPath = config.ghPath;
        if (config.defaultTimeoutMs)
            this.defaultTimeoutMs = config.defaultTimeoutMs;
        if (config.defaultListLimit)
            this.defaultListLimit = config.defaultListLimit;
        if (config.agentEnvInjection !== undefined)
            this.agentEnvInjection = config.agentEnvInjection;
        if (config.maxOutputChars) {
            this.maxOutputChars = config.maxOutputChars;
            if (!config.maxOutputBytes)
                this.maxOutputBytes = config.maxOutputChars * 4;
        }
        if (config.maxOutputBytes)
            this.maxOutputBytes = config.maxOutputBytes;
    }
    /** 注入代理管理器（main.ts 装配时调用一次；测试可注入 mock） */
    attachProxyManager(manager) {
        this.proxyManager = manager;
    }
    /** 注入仓库作用域（main.ts 装配时调用一次；测试可不注入） */
    attachRepoScope(scope) {
        this.repoScope = scope;
    }
    /** 当前会话工作区的本地仓库清单；未装配作用域时返回「不可用」而不是伪造空列表 */
    async listLocalRepositories(execContext) {
        if (!this.repoScope) {
            return { complete: false, reasons: ['本地仓库发现不可用'], repositories: [], scannedDirs: 0 };
        }
        return this.repoScope.listLocal(execContext);
    }
    /**
     * 解析命令实际执行的工作区根目录
     * 严格遵循数据事实源与工作区物理所有权，消除越权篡改：
     * 1. 显式路径第一优先级：调用方只要显式指定了路径，该物理路径即为唯一事实源，原样返回自身；
     *    绝不递归扫描子目录、绝不越权篡改；无 Git 目录则让下游探测真实反映无 Git 状态；
     * 2. 仅在未显式指定 cwd 时，才尝试使用 sessionId 或环境变量 DSH_SESSION_ID 反查工作区；
     * 3. 仅在完全未指定 cwd 且无会话时（全局命令行调用），才兜底回退到最近活跃的 Git 工作区或 process.cwd()。
     */
    resolveWorkspaceCwd(explicitCwd, explicitSessionId) {
        // 1. 显式路径第一优先级：只要显式指定了路径且在磁盘真实存在，原样返回该目录作为唯一事实源！
        // 绝不进入子目录去“借用”子项目的 Git 仓库，杜绝在聚合目录或未绑定工作区中张冠李戴！
        if (explicitCwd && fs.existsSync(explicitCwd)) {
            return explicitCwd;
        }
        // 2. 仅在未显式指定 cwd 时，使用显式传入的 sessionId 或环境变量中的 DSH_SESSION_ID 反查
        const targetSessionId = explicitSessionId || process.env.DSH_SESSION_ID;
        if (targetSessionId) {
            const sessionPath = findWorkspacePathBySession(targetSessionId);
            if (sessionPath && fs.existsSync(sessionPath)) {
                return sessionPath;
            }
        }
        // 3. 仅在完全没有显式指定目录与会话工作区（如无上下文的全局调用）时，才从工作区配置中匹配最近活跃且明确具备 .git 的仓库路径
        const recent = findMostRecentWorkspacePath();
        if (recent)
            return recent;
        return explicitCwd || process.cwd();
    }
    /**
     * 18 个工具的唯一工作区入口：把 execContext 归一成 `{ cwd, sessionId }`。
     *
     * 为什么必须走这里而不是各工具写 `execContext?.cwd || process.cwd()`：
     * 三级解析里第 1 级是「显式 cwd 且磁盘存在即原样返回」，而 `process.cwd()`
     * 恒满足该条件——于是第 2 级「按 sessionId 反查真实工作区」**永远不会触发**。
     * 工具层把 `process.cwd()` 当兜底传下去，等于把整个会话亲和机制架空。
     *
     * ⚠️ 刻意**不复用** `resolveWorkspaceCwd` 的第 3 级（`findMostRecentWorkspacePath`）：
     * 那一级是给「完全无上下文的 CLI 场景」用的，会把目录定到**最近活跃的任意仓库**。
     * 工具调用的默认目录必须可预测——落到一个与本会话无关的仓库意味着读错库、
     * 更糟的是写到错库（merge / release create / label delete 都会打错地方）。
     * 实测：抹掉 DSH_SESSION_ID 后 `resolveWorkspaceCwd(undefined, undefined)` 返回的是
     * 一个与本会话无关的仓库路径，而 `process.cwd()` 是当前进程目录。
     *
     * 解析顺序：显式 cwd（原样透传，含不存在的情况，与旧行为一致）→ session 反查 →
     * process.cwd()。三级都拿不到时才回到进程目录，与 s5 之前的兜底完全一致。
     *
     * ⚠️ `agent.id` 必须参与反查：DSH 真实的 ToolRunContext（宿主 tools 服务的
     * `ToolExecutionInput`）只有 `agent: { id: SessionId }`，**既没有 cwd 也没有 sessionId**。
     * 早先只认 `sessionId` / `session.id` / 环境变量，于是这一级在桌面端永远不触发，
     * 所有工具退化到宿主进程的 process.cwd()（实测是 profile 目录）——表现为 `repo`
     * 留空时无法自动识别仓库、`body_file` 这类相对路径参数被解析到错误目录。
     * 这里改成「候选逐个试到命中为止」而非短路：任一来源能反查到工作区就返回。
     */
    resolveExecScope(execContext) {
        const signal = execContext?.signal;
        const candidates = [
            execContext?.sessionId,
            execContext?.session?.id,
            execContext?.agent?.id,
            process.env.DSH_SESSION_ID,
        ].filter((id) => typeof id === 'string' && id.length > 0);
        // 1) 显式 cwd 原样透传：这是唯一事实源，不做存在性替换，也不许被会话反查覆盖
        if (execContext?.cwd)
            return { cwd: execContext.cwd, sessionId: candidates[0], signal };
        // 2) 按会话反查真实工作区：候选之间是或关系，任一击即返回（查出空就试下一个）
        for (const sessionId of candidates) {
            const fromSession = findWorkspacePathBySession(sessionId);
            if (fromSession)
                return { cwd: fromSession, sessionId, signal };
        }
        // 3) 兜底到进程目录。**不**调用 findMostRecentWorkspacePath()
        return { cwd: process.cwd(), sessionId: candidates[0], signal };
    }
    /**
     * 安全执行 gh 命令
     * 采用 execFile 参数数组隔离，彻底杜绝 Shell 字符串拼接注入漏洞
     */
    async run(args, options = {}) {
        // 优先使用显式 options.signal，缺省回落当前工具/命令调用链的 AsyncLocalStorage 信号。
        // 已中止的调用绝不再 spawn 子进程，直接向上传播规范的 AbortError。
        const signal = options.signal ?? currentAbortSignal();
        throwIfAborted(signal);
        /*
         * gh 子进程调用计数（只增不清零）。
         *
         * 为什么放在 executor 而不是各工具里手数：任务原语（github_task）必须能如实
         * 汇报 `cost.ghCalls`，而「原语是否真的省钱」是它存在的唯一判据。
         * 手写计数必然与实际调用漂移——真实调用点只有这里一个。
         */
        this.ghCalls++;
        const cwd = this.resolveWorkspaceCwd(options.cwd, options.sessionId);
        const timeout = options.timeoutMs || this.defaultTimeoutMs;
        // 二进制模式（如 gh api 下载图片字节流）：stdout 保持 Buffer，绕过 UTF-8
        // 字符串转换（PNG 等二进制经 utf8 解码必然损坏），也不做截断（截断只面向
        // 文本 Token 预算）。显式开启才生效，既有调用方零感知。
        const binary = options.binary === true;
        try {
            // stdin 显式传入时走 spawn 通道：execFile 的 input 选项在本机从不真正写入
            // （详见 spawnWithStdin 注释），gh secret set 等命令会挂到超时。其余调用
            // 保持 execFileAsync 原路径零改动。
            const commonOpts = {
                cwd,
                env: {
                    ...process.env,
                    GH_NO_UPDATE_NOTIFIER: '1', // 禁用 CLI 版本更新检查，避免污染 stdout
                    NO_COLOR: '1', // 禁用 ANSI 颜色转义字符
                    // 代理环境变量注入在 options.env 之前：调用方显式传入的 env 仍可覆盖
                    // 代理（保持 options.env 的既有语义优先级），正常调用方不传则代理生效。
                    ...(this.proxyManager?.getEnv('gh') || {}),
                    // gh 官方 agent 识别信号（detect.go 最高优先级通用变量）：≥2.99 切 text-only
                    // spinner、≥2.100 误用时打印完整 help、telemetry 归因到 dsh；<2.99 忽略之。
                    // 覆盖继承自宿主环境的同名变量——插件比外层环境更清楚自己的直接驱动者是
                    // DSH（嵌套 agent 场景归因不失真）；options.env 仍可覆盖（与代理变量同语义）。
                    ...(this.agentEnvInjection ? { AI_AGENT: 'dsh' } : {}),
                    ...options.env,
                },
            };
            let stdout;
            let stderr;
            if (options.stdin !== undefined) {
                const r = await spawnWithStdin(this.ghPath, args, { ...commonOpts, timeout, stdin: options.stdin, signal });
                stdout = r.stdout;
                stderr = r.stderr;
            }
            else {
                const r = await execFileAsync(this.ghPath, args, {
                    ...commonOpts,
                    timeout,
                    maxBuffer: 15 * 1024 * 1024, // 15MB 进程缓冲
                    ...(signal ? { signal } : {}),
                    ...(binary ? { encoding: 'buffer' } : {}),
                });
                stdout = r.stdout;
                stderr = r.stderr;
            }
            // 二进制通道：Buffer 原样返回（调用方自行写文件/校验魔数），stderr 仅作
            // 错误线索不做输出回退——把错误提示字节当图片保存毫无意义。
            // TS 无法从 options 展开的 encoding 键收窄 stdout 类型，这里显式归一化。
            if (binary) {
                const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(String(stdout ?? ''));
                const errBuf = Buffer.isBuffer(stderr) ? stderr : (stderr ? Buffer.from(String(stderr)) : null);
                if (!buf.length) {
                    const errMsg = errBuf ? errBuf.toString('utf8').trim() : '';
                    const msg = errMsg || '二进制输出为空';
                    return { ok: false, error: msg, errorKind: classifyGhError(msg) };
                }
                return { ok: true, data: buf, binaryBytes: buf.length, truncated: false };
            }
            const outText = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout ?? '');
            const errText = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr ?? '');
            let rawOutput = outText.trim();
            if (!rawOutput && errText) {
                rawOutput = errText.trim();
            }
            const maxChars = options.maxOutputChars ?? this.maxOutputChars;
            // 字节上限联动推导：若调用方显式放宽了字符上限（如放宽到 1MB），未指定 maxOutputBytes 时
            // 必须按 4 倍自动放宽，绝不能死板回落到全局实例的 96KB（否则 >96KB 的输出会被静默判定截断）。
            // 取 Math.max 是为了不压低用户在 Config 里配置的更大 maxOutputBytes。
            const maxBytes = options.maxOutputBytes ??
                (options.maxOutputChars
                    ? Math.max(options.maxOutputChars * 4, this.maxOutputBytes)
                    : this.maxOutputBytes);
            const outcome = truncateOutput(rawOutput, maxChars, maxBytes);
            rawOutput = outcome.text;
            const truncated = outcome.truncated;
            // 如果未被截断且命令带有 --json 或包含 api，尝试解析为 JSON
            if (!options.rawText && !truncated && (args.includes('--json') || args.includes('api'))) {
                try {
                    const parsed = JSON.parse(rawOutput);
                    return { ok: true, data: parsed, rawOutput, truncated: false };
                }
                catch {
                    // 部分特殊命令可能输出空数组或文本，降级为 rawOutput
                    return { ok: true, rawOutput, truncated };
                }
            }
            return { ok: true, rawOutput, truncated };
        }
        catch (err) {
            // 调用方取消信号触发的中止必须原样向上传播 AbortError（DSH tools 契约），
            // 绝不降级成普通 GhResult 或普通 Error（否则注册表无法记为 TOOL_ABORTED）。
            if (signal?.aborted || (signal && isAbortError(err))) {
                throw toAbortError(signal, err);
            }
            let friendlyError = err.message || '执行失败';
            if (err.code === 'ENOENT') {
                friendlyError = '系统未检测到 GitHub CLI (gh)。请先在系统终端安装: Windows 运行 `winget install GitHub.cli`，macOS 运行 `brew install gh`。';
            }
            else if (err.killed && err.signal === 'SIGTERM') {
                friendlyError = `GitHub CLI 命令执行超时 (${timeout}ms)。请检查网络连通性。`;
            }
            else if (err.stderr) {
                const stderrText = String(err.stderr).trim();
                if (stderrText.includes('gh auth login') || stderrText.includes('authentication required')) {
                    friendlyError = 'GitHub 尚未登录。请在系统终端执行 `gh auth login`，或在聊天框输入 `/gh status` 查看诊断。';
                }
                else {
                    friendlyError = stderrText;
                }
            }
            // 失败时若子进程输出了 stdout（如 gh skill publish 校验未通过时的 TSV 诊断行），
            // 予以保留并应用同样的字符/字节截断预算，以便上层渲染器结构化解析诊断信息，避免丢失关键现场
            let rawOutput;
            if (err.stdout) {
                const outText = Buffer.isBuffer(err.stdout) ? err.stdout.toString('utf8') : String(err.stdout);
                if (outText.trim()) {
                    rawOutput = truncateOutput(outText.trim(), this.maxOutputChars, this.maxOutputBytes).text;
                }
            }
            // 权限不足时的处置指引。
            //
            // 为什么在 executor 层拼进 error，而不是让 97 个工具调用点各自 `throw new Error(res.error + hint)`：
            // 全仓有 97 处 `throw new Error(res.error)`，逐一改必然遗漏；而模型只能看到 error
            // 字符串，不拼进去等于永远看不到指引。在唯一的事实源处拼一次，所有调用点自动获益。
            //
            // permissionRemedy 字段仍然独立保留：程序化消费方（未来的 UI、诊断面板）
            // 可以只取指引而不用从 error 里再解析一遍。
            const remedy = permissionRemedy(friendlyError, args.join(' '));
            const finalError = remedy ? `${friendlyError}\n\n${remedy}` : friendlyError;
            return {
                ok: false,
                error: finalError,
                rawOutput,
                // 失败语义分类：上层（概览路由 / UI 重试器）据此决定是重试、回退快照
                // 还是直接把「仓库关了 Issues」降级成空列表。分类只有这一处事实源。
                errorKind: classifyGhError(friendlyError),
                ...(remedy ? { permissionRemedy: remedy } : {}),
            };
        }
    }
    /**
     * 检查宿主机当前 GitHub CLI 的认证状态与账号信息
     *
     * @param cwd 解析工作区用的路径
     * @param bypassCache 跳过进程内缓存。`/gh status` 这类人类显式发起的诊断必须看到实时结果，
     *   而 Web 面板每次挂载都会来问一次，重复执行实测要 5.4 秒，属于纯浪费。
     */
    async checkAuth(cwd, bypassCache = false) {
        const now = Date.now();
        if (!bypassCache && this.authCache && now - this.authCache.at < AUTH_CACHE_TTL_MS) {
            return this.authCache.value;
        }
        const value = await this.probeAuth(cwd);
        // 成功登录且无网络故障时落缓存
        if (value.loggedIn && !value.networkError) {
            this.authCache = { at: now, value };
        }
        else if (value.networkError && this.authCache && this.authCache.value.loggedIn) {
            // 容灾保全：若本次刷新遭遇网络波动，但之前已有确凿的有效登录缓存，
            // 保全已有登录身份，仅追加网络异常标识，绝不让界面闪烁误报为「未登录」
            return {
                ...this.authCache.value,
                networkError: true,
                networkErrorReason: value.networkErrorReason,
            };
        }
        return value;
    }
    /**
     * 获取当前 gh 版本号（带 30s TTL 缓存），失败返回 null。
     * 底层直连 execFileAsync 而不走 this.run()：run() 会先解析工作区（可能读
     * workspace.json 与目录扫描）再做截断/JSON 解析，对一次 10ms 的版本字符串
     * 查询是纯开销；直连也彻底规避 runGuarded → 探测 → run 的递归风险。
     */
    async getGhVersion() {
        const now = Date.now();
        if (this.ghVersionCache && now - this.ghVersionCache.at < GH_VERSION_CACHE_TTL_MS) {
            return this.ghVersionCache.value;
        }
        const version = parseGhVersion(await this.probeGhVersionRaw());
        // 只缓存成功解析值：失败不落缓存，用户装好 gh 后下一次探测立即生效
        if (version) {
            this.ghVersionCache = { at: now, value: version };
        }
        return version;
    }
    /**
     * 底层版本探测（独立方法而非内联：测试需要在不触发真实子进程的前提下
     * 验证 getGhVersion 的缓存分支——覆写此方法即注入确定输出）。
     * 直连 execFileAsync 而不走 this.run()：run() 会先解析工作区（可能读
     * workspace.json 与目录扫描）再做截断/JSON 解析，对一次 10ms 的版本字符串
     * 查询是纯开销；直连也彻底规避 runGuarded → 探测 → run 的递归风险。
     */
    async probeGhVersionRaw() {
        try {
            const { stdout } = await execFileAsync(this.ghPath, ['--version'], {
                timeout: 3_000,
                windowsHide: true,
            });
            return String(stdout);
        }
        catch {
            // 未安装/超时/PATH 抖动：返回空串，由 parseGhVersion 归一为 null → fail-open
            return '';
        }
    }
    /**
     * 守卫执行器：按 gh 版本门槛路由「主命令 → 降级链路 → 升级指引」三态。
     *
     * 为什么是「检查+执行」一体的方法而非纯探测接口：检查与执行分离会在两者之间
     * 留下竞隙（版本可能在间隙变化），且降级标注逻辑会被迫散落到每个工具的 if/else。
     *
     * fail-open 纪律：版本探测自身失败（null）时直接执行主命令——守卫是路由优化
     * 不是安全边界，探测故障不应拦截业务；gh 未安装场景由主命令产出既有 ENOENT
     * 安装引导，这里不重复造错误路径。
     */
    async runGuarded(args, options = {}) {
        const { minVersion, capability, fallback, ...runOptions } = options;
        if (!minVersion) {
            return this.run(args, runOptions);
        }
        const current = await this.getGhVersion();
        // 探测失败 fail-open：直接执行主命令（见方法注释），错误路径交由主命令的既有处理
        if (current === null || compareGhVersions(current, minVersion) >= 0) {
            return this.run(args, runOptions);
        }
        if (fallback) {
            const res = await fallback();
            return {
                ...res,
                degraded: true,
                degradedReason: `当前 gh ${current} 低于 ${capability || minVersion} 所需版本 ${minVersion}，已切换 API 降级链路`,
            };
        }
        return {
            ok: false,
            error: `此能力需要 gh ≥ ${minVersion}（当前 ${current}）。${this.getGhUpgradeHint()}`,
        };
    }
    /** gh 升级命令按平台提示（复用三态状态机的平台判断口径） */
    getGhUpgradeHint() {
        return getGhUpgradeHint();
    }
    /**
     * 本地 Git 状态只读探测（白名单通道）。
     *
     * 这是本插件首次执行 git（此前仅 gh）——git 存在大量写命令，风险等级高于 gh，
     * 因此白名单不落在「命令名过滤」而落在「命令形态常量」：spawn 参数是下方
     * 硬编码的数组字面量，无任何动态拼接路径，写操作物理不可达（cwd 之外零输入，
     * 而 cwd 本身也是插件解析的工作区路径）。
     *
     * 零网络：status 基于 remote-tracking ref（上次 fetch 的快照），毫秒级本地读取，
     * 符合 global-overview 端点「工作区探测不发网络」的性能红线。
     */
    async getLocalGitStatus(cwd, timeoutMs = 3_000, signal) {
        try {
            // 默认 3s：概览面板只是"读不到就不渲染这一行"的兜底语义。
            // 但安全闸门（ensureCleanWorkspace）必须显式传更长超时——大型仓库 / 网络盘上
            // `git status` 冷启动超 3s 很常见，用 3s 会把"读不到"误判成"有风险"。
            const { stdout } = await execFileAsync('git', ['status', '-sb', '--porcelain'], {
                cwd: cwd || undefined,
                timeout: timeoutMs,
                windowsHide: true,
                // 发现器在预算到期时会取消在途探测：不传下去就只能等它自然结束
                ...(signal ? { signal } : {}),
            });
            return parseGitStatusOutput(String(stdout), 2000);
        }
        catch {
            // 非 Git 目录 / git 未安装 / 超时：静默降级为 null（调用方自行决定语义）
            return null;
        }
    }
    /**
     * 分页获取本地未提交文件列表（无网络开销，纯本地毫秒级响应）
     */
    async getUncommittedFiles(cwd, limit = 15, skip = 0) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        try {
            const { stdout } = await execFileAsync('git', ['status', '-sb', '--porcelain'], {
                cwd: targetCwd || undefined,
                timeout: 3_000,
                windowsHide: true,
            });
            // 允许解析上限 2000 个文件
            const parsed = parseGitStatusOutput(String(stdout), 2000);
            if (!parsed) {
                return { items: [], totalCount: 0, hasMore: false };
            }
            const allFiles = parsed.dirtyFiles || [];
            const totalCount = parsed.dirtyCount;
            const safeSkip = Math.max(0, skip);
            const safeLimit = Math.max(1, limit);
            const items = allFiles.slice(safeSkip, safeSkip + safeLimit);
            const hasMore = safeSkip + items.length < totalCount;
            return { items, totalCount, hasMore };
        }
        catch {
            return { items: [], totalCount: 0, hasMore: false };
        }
    }
    /**
     * 获取指定文件的未提交 Git Diff 对比（Unified Diff 格式）。
     * 严格实施路径穿越安全校验；支持已跟踪修改文件、暂存文件与未跟踪新增文件（??）。
     */
    async getFileDiff(cwd, relativePath) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        if (!relativePath || typeof relativePath !== 'string') {
            return { ok: false, filePath: '', error: '缺少目标文件路径' };
        }
        // 路径安全防线：严格防止路径穿越
        const cleanRel = relativePath.trim().replace(/\\/g, '/');
        const resolvedTarget = path.resolve(targetCwd);
        const resolvedFile = path.resolve(targetCwd, cleanRel);
        if (!resolvedFile.startsWith(resolvedTarget + path.sep) && resolvedFile !== resolvedTarget) {
            return { ok: false, filePath: cleanRel, error: '非法路径，禁止访问工作区外部文件' };
        }
        try {
            // 1. 先用 porcelain status 获取该文件的状态码
            // 默认值必须为空：旧实现默认 'M'，导致工作区干净的文件被报成「已修改」
            // （UI 表现为"文件被改了，但 diff 是空的"）。状态只从 porcelain 结果推导。
            let fileStatus = '';
            try {
                const { stdout: statusOut } = await execFileAsync('git', ['status', '--porcelain', '--', cleanRel], {
                    cwd: targetCwd || undefined,
                    timeout: 2_000,
                    windowsHide: true,
                });
                const trimmed = String(statusOut).trim();
                if (trimmed) {
                    fileStatus = trimmed.slice(0, 2).trim() || 'M';
                }
            }
            catch { }
            // 2. 如果是未跟踪新增文件 (??)
            if (fileStatus === '??') {
                if (!fs.existsSync(resolvedFile)) {
                    return { ok: false, filePath: cleanRel, error: '目标文件不存在' };
                }
                const stat = fs.statSync(resolvedFile);
                if (stat.isDirectory()) {
                    return { ok: false, filePath: cleanRel, error: '目标路径为目录而非文件' };
                }
                // 读取文件前 8KB 探测是否为二进制
                const fd = fs.openSync(resolvedFile, 'r');
                const probeBuf = Buffer.alloc(Math.min(stat.size, 8192));
                fs.readSync(fd, probeBuf, 0, probeBuf.length, 0);
                fs.closeSync(fd);
                if (probeBuf.includes(0)) {
                    return {
                        ok: true,
                        filePath: cleanRel,
                        status: '??',
                        isBinary: true,
                        diff: 'Binary file (untracked)',
                        additions: 0,
                        deletions: 0,
                    };
                }
                const content = fs.readFileSync(resolvedFile, 'utf8');
                const lines = content.split('\n');
                // 截断保护：最多展示 1500 行防卡死
                const maxLines = 1500;
                const truncated = lines.length > maxLines;
                const displayLines = truncated ? lines.slice(0, maxLines) : lines;
                const diffBody = displayLines.map((l) => '+' + l).join('\n') + (truncated ? '\n... [差异过大，已截断展示前 1500 行]' : '');
                const fullDiff = `diff --git a/${cleanRel} b/${cleanRel}\nnew file mode 100644\n--- /dev/null\n+++ b/${cleanRel}\n@@ -0,0 +1,${lines.length} @@\n${diffBody}`;
                return {
                    ok: true,
                    filePath: cleanRel,
                    status: '??',
                    diff: fullDiff,
                    additions: lines.length,
                    deletions: 0,
                    isBinary: false,
                };
            }
            // 3. 已跟踪文件（M, D, A 等）：执行 git diff HEAD -- <cleanRel>
            let rawDiff = '';
            try {
                const { stdout } = await execFileAsync('git', ['diff', 'HEAD', '--', cleanRel], {
                    cwd: targetCwd || undefined,
                    timeout: 4_000,
                    windowsHide: true,
                    maxBuffer: 5 * 1024 * 1024,
                });
                rawDiff = String(stdout);
            }
            catch {
                // 无 HEAD 场景（空仓库初次提交前），优雅降级为 git diff -- <cleanRel>
                try {
                    const { stdout } = await execFileAsync('git', ['diff', '--', cleanRel], {
                        cwd: targetCwd || undefined,
                        timeout: 4_000,
                        windowsHide: true,
                        maxBuffer: 5 * 1024 * 1024,
                    });
                    rawDiff = String(stdout);
                }
                catch { }
            }
            // 如果 diff 为空但处于已删除状态（D），或者在 staged 中
            if (!rawDiff) {
                try {
                    const { stdout: stagedDiff } = await execFileAsync('git', ['diff', '--cached', '--', cleanRel], {
                        cwd: targetCwd || undefined,
                        timeout: 3_000,
                        windowsHide: true,
                    });
                    rawDiff = String(stagedDiff);
                }
                catch { }
            }
            if (rawDiff.includes('Binary files differ') || rawDiff.includes('GIT binary patch')) {
                return {
                    ok: true,
                    filePath: cleanRel,
                    status: fileStatus || 'M',
                    isBinary: true,
                    diff: 'Binary files differ',
                    additions: 0,
                    deletions: 0,
                };
            }
            const diffStats = parseUncommittedDiff(rawDiff);
            // 截断保护：行数超过 1500 行时截断
            const diffLines = rawDiff.split('\n');
            let finalDiff = rawDiff;
            if (diffLines.length > 1500) {
                finalDiff = diffLines.slice(0, 1500).join('\n') + '\n... [差异过大，已截断展示前 1500 行]';
            }
            return {
                ok: true,
                filePath: cleanRel,
                // porcelain 没给状态且没有 diff → 该文件其实是干净的，显式标 'clean' 而不是伪造成 'M'
                status: fileStatus || (finalDiff ? 'M' : 'clean'),
                diff: finalDiff || '没有检测到文本差异',
                additions: diffStats.additions,
                deletions: diffStats.deletions,
                isBinary: false,
            };
        }
        catch (err) {
            return { ok: false, filePath: cleanRel, error: err?.message || '获取文件差异失败' };
        }
    }
    /**
     * 本地 Git 提交记录（三段一次返回：本地领先 / 远程领先 / 最近提交）。
     *
     * 白名单纪律与 getLocalGitStatus 同源：下方两个命令形态常量硬编码
     * （log + 修订范围语法，range 段由 hasUpstream 守卫后才拼接且仅两个
     * 固定形态 @{u}..HEAD / HEAD..@{u}——不含任何用户输入路径）。
     * 领先/落后列表基于 remote-tracking ref（上次 fetch 快照），与 status
     * 的 ahead/behind 计数同一数据口径；格式 %h|%an|%ar|%s 实测可结构化解析。
     */
    async getGitCommitLog(cwd, hasUpstream = true, limit = 15) {
        const empty = { aheadCommits: [], behindCommits: [], recent: [] };
        const logFmt = '--pretty=format:%x1e%h%x1f%H%x1f%an%x1f%ae%x1f%ad%x1f%ar%x1f%s%x1f%b%x1f';
        try {
            const recentRes = await execFileAsync('git', ['log', `-${Math.max(1, limit)}`, logFmt, '--stat', '--no-decorate'], {
                cwd: cwd || undefined,
                timeout: 4_000,
                windowsHide: true,
            });
            empty.recent = parseGitLogLines(String(recentRes.stdout));
            try {
                const countRes = await execFileAsync('git', ['rev-list', '--count', 'HEAD'], {
                    cwd: cwd || undefined,
                    timeout: 2_000,
                    windowsHide: true,
                });
                const cnt = parseInt(String(countRes.stdout).trim(), 10);
                if (!isNaN(cnt))
                    empty.totalCount = cnt;
            }
            catch { }
            if (!hasUpstream)
                return empty; // 无 upstream：领先/落后无从谈起，仅最近提交
            const aheadRes = await execFileAsync('git', ['log', '@{u}..HEAD', logFmt, '--stat', '--no-decorate'], {
                cwd: cwd || undefined,
                timeout: 3_000,
                windowsHide: true,
            });
            empty.aheadCommits = parseGitLogLines(String(aheadRes.stdout));
            const behindRes = await execFileAsync('git', ['log', 'HEAD..@{u}', logFmt, '--stat', '--no-decorate'], {
                cwd: cwd || undefined,
                timeout: 3_000,
                windowsHide: true,
            });
            empty.behindCommits = parseGitLogLines(String(behindRes.stdout));
            return empty;
        }
        catch {
            return null;
        }
    }
    /**
     * 分页获取最近提交记录（用于 Git 面板下滑触底继续加载）。
     */
    async getGitRecentLog(cwd, limit = 15, skip = 0) {
        const logFmt = '--pretty=format:%x1e%h%x1f%H%x1f%an%x1f%ae%x1f%ad%x1f%ar%x1f%s%x1f%b%x1f';
        const safeLimit = Math.min(Math.max(1, limit), 50);
        const safeSkip = Math.max(0, skip);
        const args = ['log', `-${safeLimit}`, logFmt, '--stat', '--no-decorate'];
        if (safeSkip > 0) {
            args.push('--skip', String(safeSkip));
        }
        try {
            const { stdout } = await execFileAsync('git', args, {
                cwd: cwd || undefined,
                timeout: 5_000,
                windowsHide: true,
            });
            const commits = parseGitLogLines(String(stdout));
            let totalCount;
            try {
                const countRes = await execFileAsync('git', ['rev-list', '--count', 'HEAD'], {
                    cwd: cwd || undefined,
                    timeout: 2_000,
                    windowsHide: true,
                });
                const cnt = parseInt(String(countRes.stdout).trim(), 10);
                if (!isNaN(cnt))
                    totalCount = cnt;
            }
            catch { }
            return { commits, totalCount };
        }
        catch {
            return { commits: [] };
        }
    }
    /**
     * 单条提交详情（点击提交行弹窗的数据源）。
     * 白名单纪律延续：show 命令形态常量硬编码；sha 参数经 ^[0-9a-f]{4,40}$
     * 十六进制校验后才拼接——这是 git 白名单通道首次接受「外部传入的单值」，
     * 正则把值域锁死在纯十六进制（注入面为零：任何 shell 元字符/子命令
     * 语法都不可能通过校验）。输出为 git show --stat 原文（含文件变更统计）。
     */
    async getGitCommitDetail(cwd, sha) {
        if (!/^[0-9a-f]{4,40}$/i.test(sha))
            return null; // 形态校验：纯十六进制短/全 sha
        try {
            const { stdout } = await execFileAsync('git', ['show', '--stat', '--pretty=format:%H%n%an <%ae>%n%ad%n%s%n%b', sha], {
                cwd: cwd || undefined,
                timeout: 3_000,
                windowsHide: true,
            });
            return String(stdout);
        }
        catch {
            return null;
        }
    }
    /**
     * 某次提交的完整补丁（提交详情弹窗里点单个文件时，前端按 `diff --git` 切分后取对应段）。
     *
     * 为什么整包取一次，而不是按文件逐个 `git show <sha> -- <path>`：
     * 用户点哪个文件是未知的，逐个文件来一次就是 N 次进程启动（Windows 上每次几十毫秒），
     * 同一提交内多个文件还要重复解析。一次拿全量交给前端切分，把延迟从「每次点击」
     * 摊到「打开弹窗一次」。
     *
     * 白名单纪律延续 getGitCommitDetail：sha 先过 `/^[0-9a-f]{4,40}$/i` 才拼接，
     * 值域锁死为纯十六进制，注入面为零；命令形态整体常量硬编码。各选项为什么存在：
     * - `--format=`：清空提交头。默认输出前半截是 commit/Author/Date/message，
     *   前端按 `diff --git` 切片时会把这段脏头当成第一个文件的内容；
     * - `--no-ext-diff`：用户一旦配置 `diff.external`，git 会去执行任意外部程序。
     *   这是本地服务，不能因为一条读请求就把用户的外部工具跑起来；
     * - `--no-color`：用户若设了 `color.ui=always`，patch 里会混进 ANSI 转义序列，
     *   前端按行首 `+`/`-` 判定增删行的逻辑会直接判错；
     * - `core.quotepath=false`：quotepath 为 true（git 内建默认）时非 ASCII 路径被转义成
     *   `\344\270\255` 并包上双引号（实测），前端按 `a/` 前缀切出的文件名与真实路径对不上；
     * - `--src-prefix=a/ --dst-prefix=b/`：用户全局开 `diff.noprefix=true` 时路径没有
     *   `a/`/`b/` 前缀，切分与还原文件名的逻辑全部错位，这里强制钉死前缀；
     * - 末尾 `--`：关死 sha 之后的参数位，避免可被解释成 pathspec 的输入混进命令。
     *
     * 体积护栏：大提交的 patch 可达数十 MB，整包透传给 WebView 会卡死渲染。超过
     * 400_000 字符时在**最后一个 `\ndiff --git ` 边界**处截断——绝不切在 hunk 中间，
     * 否则前端拿到半截 hunk 会渲染出错行；只有找不到边界（极端单文件巨型 diff）
     * 才硬切到上限，此时 truncated 标记让前端给出「已截断」提示。
     *
     * 空 patch 是正常结果而非错误：合并提交默认不展开 diff、空提交也没有内容，
     * 两者都返回 ok:true + 空字符串，由 UI 决定怎么展示。
     */
    async getCommitDiff(cwd, sha) {
        if (typeof sha !== 'string' || !/^[0-9a-f]{4,40}$/i.test(sha)) {
            return { ok: false, error: `非法的提交 SHA: "${sha}"（只允许十六进制短/全 SHA）` };
        }
        try {
            const { stdout } = await execFileAsync('git', [
                '-c', 'core.quotepath=false',
                'show',
                '--format=',
                '--no-color',
                '--no-ext-diff',
                '--src-prefix=a/',
                '--dst-prefix=b/',
                sha,
                '--',
            ], { cwd: cwd || undefined, timeout: 8_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024 });
            const raw = String(stdout);
            const MAX = 400_000;
            let patch = raw;
            let truncated = false;
            if (patch.length > MAX) {
                truncated = true;
                const boundary = patch.lastIndexOf('\ndiff --git ', MAX);
                patch = boundary > 0 ? patch.slice(0, boundary) : patch.slice(0, MAX);
            }
            return { ok: true, sha, patch, chars: patch.length, truncated };
        }
        catch (err) {
            // 优先回 stderr：sha 不存在（bad object）、不是本仓库等真实原因只在 stderr 里，
            // execFile 的 message 只是 "Command failed: git show …" 的包装
            const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : '';
            return { ok: false, error: stderr || err?.message || '获取提交补丁失败' };
        }
    }
    /**
     * 纯本地读取工作区的所有 Git 分支（按提交时间倒序）。
     * 包含当前 HEAD 分支标记、关联 upstream、最新提交简述与相对时间。
     * 零网络往返，毫秒级本地管道输出。
     */
    async getGitBranches(cwd) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        if (!hasGitDir(targetCwd)) {
            return null;
        }
        const fmt = '%(refname:short)|%(HEAD)|%(upstream:short)|%(committerdate:relative)|%(objectname:short)|%(subject)';
        try {
            const { stdout } = await execFileAsync('git', ['branch', '-a', '--sort=-committerdate', `--format=${fmt}`], {
                cwd: targetCwd,
                timeout: 4_000,
                windowsHide: true,
            });
            return parseGitBranchLines(String(stdout));
        }
        catch {
            return null;
        }
    }
    /**
     * 发版输入：最近 tag + 该 tag 以来的提交（供 `github_task(prepare_release)` 使用）。
     *
     * 为什么要在 executor 里开这个口子，而不是让工具自己拼 git 命令：
     * 命令形态必须集中（本文件顶部就是"git 白名单"纪律），否则每个新工具都会
     * 自己发明一套 argv，`phase34` 的契约网也就管不到它们了。
     *
     * 安全性：两条命令的形态**全部固定**——`describe --tags --abbrev=0` 无参数注入；
     * log 的修订范围段只拼 `git describe` 自己的输出，且先过 `/^[A-Za-z0-9._\/-]+$/`
     * 白名单校验，杜绝把任意字符串当 revision 传进 git。
     */
    async getReleaseInputs(cwd, fromTagOverride) {
        const empty = {
            ok: false,
            fromTag: null,
            commits: [],
            totalCommits: 0,
        };
        const runOpts = { cwd: cwd || undefined, timeout: 5_000, windowsHide: true };
        let fromTag = null;
        /*
         * 显式指定的起始 tag 优先，且**必须真的作为 range 起点**。
         *
         * 为什么强调：只拿它当「版本号基数」而不改 range，会出现「按 v1.0.0 算版本、
         * 但统计的是 v1.2.0 以来的提交」——数字与标签对不上，比直接报错更坏。
         */
        const override = typeof fromTagOverride === 'string' ? fromTagOverride.trim() : '';
        if (override) {
            /*
             * 两条校验缺一不可：
             * - 字符白名单挡住 `;` `$()` 这类命令注入；
             * - **禁止以 `-` 开头**：它会被拼进 `git log <tag>..HEAD` 的第一个位置，
             *   git 会把 `-p..HEAD` 当成未知选项（实测报错）。虽然成不了真正的注入，
             *   但「用户输入永远不许以 - 开头」是这条通道的基本纪律。
             */
            if (override.startsWith('-') || !/^[A-Za-z0-9._/-]+$/.test(override)) {
                return { ...empty, error: `非法的 from_tag：${override}（只允许字母/数字/./_/-/，且不能以 - 开头）` };
            }
            fromTag = override;
        }
        else {
            try {
                const tagRes = await execFileAsync('git', ['describe', '--tags', '--abbrev=0'], runOpts);
                const raw = String(tagRes.stdout || '').trim();
                // 白名单：describe 的输出来自仓库自身，但仍要挡住 `..`、空白与 shell 元字符
                if (raw && /^[A-Za-z0-9._/-]+$/.test(raw))
                    fromTag = raw;
            }
            catch {
                // 没有任何 tag 是正常状态（新仓库），不是错误
                fromTag = null;
            }
        }
        try {
            const range = fromTag ? `${fromTag}..HEAD` : 'HEAD';
            const logRes = await execFileAsync('git', 
            // %b 带出提交正文：BREAKING CHANGE 常常只写在正文里，只看标题会漏判 major
            ['log', range, '-n', '300', '--pretty=format:%x1e%h%x1f%s%x1f%an%x1f%ad%x1f%b'], runOpts);
            const text = String(logRes.stdout || '');
            const commits = text
                .split('\x1e')
                .map((chunk) => chunk.trim())
                .filter(Boolean)
                .map((chunk) => {
                const parts = chunk.split('\x1f');
                return {
                    sha: String(parts[0] || ''),
                    subject: String(parts[1] || ''),
                    author: String(parts[2] || ''),
                    date: String(parts[3] || ''),
                    // 正文只取前 500 字符：够判 BREAKING CHANGE，又不至于把整包撑大
                    body: String(parts.slice(4).join('\x1f') || '').slice(0, 500),
                };
            });
            return { ok: true, fromTag, commits, totalCommits: commits.length };
        }
        catch (err) {
            if (isAbortError(err) || currentAbortSignal()?.aborted) {
                throw toAbortError(currentAbortSignal(), err);
            }
            return { ...empty, fromTag, error: err?.message || '读取提交记录失败' };
        }
    }
    /**
     * 工作区干净度闸门（唯一实现）。
     *
     * 为什么抽成公共方法：会改变工作区分支/内容的入口有三条——界面切分支（switchGitBranch）、
     * `github_pr(checkout)`、`github_issue(develop)`。此前只有第一条有脏检查，后两条直穿，
     * 于是「强阻断」的成文承诺只对界面成立。安全不变量必须只有一处实现。
     *
     * 三态语义（fail-closed）：
     * - `null`（git 读不到）→ 拒绝。读不到状态≠干净，放行等于闸门失效。
     * - `dirtyCount > 0` → 拒绝，并带前 5 条样例便于用户判断。
     * - 其余 → 放行。
     *
     * 超时为什么单独给 20s：`getLocalGitStatus` 默认 3s 是给概览面板用的（读不到就不渲染那一行），
     * 但这里是一次安全判决——大型仓库 / 网络盘 / OneDrive 同步目录下 `git status` 冷启动超 3s
     * 很常见，用 3s 会把"慢"误判成"脏/不可用"，直接把 checkout 挡死。
     */
    async ensureCleanWorkspace(cwd) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        // 先区分"根本不是 Git 仓库"与"是仓库但读不到状态"——两者对用户的可操作性完全不同。
        if (!hasGitDir(targetCwd)) {
            return {
                ok: false,
                reason: 'unknown',
                dirtyCount: 0,
                samples: [],
                error: `当前目录不是 Git 仓库（${targetCwd}），无法执行需要切换分支的操作。`,
            };
        }
        const gitSt = await this.getLocalGitStatus(targetCwd, 20_000);
        if (gitSt === null) {
            return {
                ok: false,
                reason: 'unknown',
                dirtyCount: 0,
                samples: [],
                error: '读取工作区 Git 状态失败（git 不可用、超时或权限不足）。为避免覆盖本地改动，已拒绝执行。',
            };
        }
        if (gitSt.dirtyCount > 0) {
            return {
                ok: false,
                reason: 'dirty',
                dirtyCount: gitSt.dirtyCount,
                samples: (gitSt.dirtyFiles || []).slice(0, 5).map((f) => `${f.status} ${f.path}`),
                error: `工作区有 ${gitSt.dirtyCount} 个未提交的文件变更。为防止代码被覆盖，请先提交或保存后再执行。`,
            };
        }
        return { ok: true, dirtyCount: 0, samples: [] };
    }
    /**
     * 安全切换当前工作区的 Git 分支。
     * 三重安全防御纪律：
     * 1. 目标工作区必须存在有效的 .git 目录；
     * 2. 分支名称严格执行字符白名单校验，防命令行参数注入；
     * 3. 工作区干净度交给 ensureCleanWorkspace（唯一实现，与 checkout / develop 共用）。
     */
    async switchGitBranch(cwd, branchName) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        if (!hasGitDir(targetCwd)) {
            return { ok: false, error: '当前工作区不是有效的 Git 仓库' };
        }
        const cleanBranch = (branchName || '').trim();
        // 安全白名单校验：只允许字母、数字、点号、斜杠、减号和下划线，禁止以 - 开头（防 flag 注入），禁止包含连续点号 ..
        if (!cleanBranch || cleanBranch.startsWith('-') || cleanBranch.includes('..') || cleanBranch.includes('\\') || !/^[a-zA-Z0-9_\/.-]+$/.test(cleanBranch)) {
            return { ok: false, error: '非法分支名称，仅允许字母、数字、短横线、下划线与斜杠组合' };
        }
        // 防线二：工作区未提交变更阻断（Dirty File Guard）
        const guard = await this.ensureCleanWorkspace(targetCwd);
        if (!guard.ok) {
            return { ok: false, error: guard.error };
        }
        try {
            let args = ['checkout', cleanBranch];
            let targetName = cleanBranch;
            if (cleanBranch.startsWith('origin/')) {
                targetName = cleanBranch.replace(/^origin\//, '');
                // 若本地已有同名分支，直接切本地；若无则通过 --track 建立追踪分支
                const branches = await this.getGitBranches(targetCwd);
                const hasLocal = branches?.branches.some((b) => !b.isRemote && b.name === targetName);
                args = hasLocal ? ['checkout', targetName] : ['checkout', '--track', cleanBranch];
            }
            await execFileAsync('git', args, {
                cwd: targetCwd,
                timeout: 5_000,
                windowsHide: true,
            });
            return { ok: true, currentBranch: targetName };
        }
        catch (err) {
            const stderr = err?.stderr?.toString().trim();
            const msg = stderr || err?.message || '切换分支失败';
            return { ok: false, error: msg };
        }
    }
    /**
     * 推导当前工作区可供用户切换的全部关联 GitHub 仓库列表。
     *
     * 数据来源（纯本地+拓扑合成，零新增网络开销）：
     * 1. 扫描本地 .git/config 的所有 GitHub remote（如 origin, upstream 等）；
     * 2. 若当前仓库为 Fork 且存在 parent（上游），合并上游仓库（支持本地未配 upstream 的情形）；
     * 3. 标识当前基准 (isCurrent) 及角色 (fork, upstream, origin, parent)。
     */
    getAssociatedRepos(cwd, currentRepo, currentUser) {
        const items = [];
        const seen = new Set();
        const cfg = this.readParsedGitConfig(cwd);
        if (cfg && Array.isArray(cfg.remotes)) {
            for (const r of cfg.remotes) {
                const gh = parseGithubUrl(r.url);
                if (!gh)
                    continue;
                const full = `${gh.owner}/${gh.repo}`;
                const fullKey = full.toLowerCase();
                if (seen.has(fullKey))
                    continue;
                seen.add(fullKey);
                const isCurrent = Boolean(currentRepo && currentRepo.nameWithOwner && currentRepo.nameWithOwner.toLowerCase() === fullKey);
                let role = 'remote';
                if (r.name === 'upstream') {
                    role = 'upstream';
                }
                else if (currentUser && gh.owner.toLowerCase() === currentUser.toLowerCase()) {
                    role = 'fork';
                }
                else if (r.name === 'origin') {
                    role = 'origin';
                }
                items.push({
                    nameWithOwner: full,
                    remoteName: r.name,
                    url: `https://github.com/${full}`,
                    isCurrent,
                    role,
                });
            }
        }
        // 若当前是在线识别出的 Fork 仓库且存在 parent，但本地尚未配置 upstream remote
        if (currentRepo?.isFork && currentRepo.parent?.nameWithOwner) {
            const parentFull = currentRepo.parent.nameWithOwner;
            const parentKey = parentFull.toLowerCase();
            if (!seen.has(parentKey)) {
                seen.add(parentKey);
                const isCurrent = Boolean(currentRepo.nameWithOwner && currentRepo.nameWithOwner.toLowerCase() === parentKey);
                items.push({
                    nameWithOwner: parentFull,
                    url: currentRepo.parent.url || `https://github.com/${parentFull}`,
                    isCurrent,
                    role: 'parent',
                });
            }
        }
        return items;
    }
    /**
     * 设置当前工作区的默认基准 GitHub 仓库（调用官方 `gh repo set-default` 并在本地 git config 持久化）。
     *
     * 为什么调用 gh repo set-default：
     * 1. 它会在 .git/config 写入 `remote.<name>.gh-resolved = base`，这是官方的持久化事实源；
     * 2. 执行后，不仅本插件的 Web 驾驶舱，外部系统终端中运行的 gh pr, gh issue, gh run 也将 100% 对齐；
     * 3. 严格做参数格式校验，仅允许合法的 owner/repo 或合法 remote 别名，杜绝命令注入。
     */
    async setDefaultRepo(cwd, targetRepoOrRemote) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        if (!hasGitDir(targetCwd)) {
            return { ok: false, error: '当前工作区不是有效的 Git 仓库' };
        }
        const clean = (targetRepoOrRemote || '').trim();
        // 安全白名单校验：只允许字母、数字、点号、短横线、下划线及至多一个斜杠（owner/repo 或 remoteName）
        if (!clean || clean.startsWith('-') || clean.includes('..') || clean.includes('\\') || !/^[a-zA-Z0-9_.-]+(\/[a-zA-Z0-9_.-]+)?$/.test(clean)) {
            return { ok: false, error: '非法目标仓库参数，仅允许 owner/repo 或有效 remote 别名' };
        }
        const r = await this.run(['repo', 'set-default', clean], {
            cwd: targetCwd,
            timeoutMs: 10_000,
        });
        if (!r.ok) {
            return { ok: false, error: r.error || '设置默认基准仓库失败' };
        }
        return { ok: true, target: clean };
    }
    /**
     * 获取 Pull Request 完整详情与变更 Diff 数据（用于 PR 在线审阅与代码比对）。
     *
     * 架构设计：
     * 1. 严格参数白名单校验（PR 编号必须为正整数，repo 必须为合法 owner/repo 格式）；
     * 2. 并行拉取元数据 (gh pr view) 与 Unified Diff (gh pr diff)；
     * 3. 在内存通过 splitUnifiedDiff 对 Diff 原文按修改文件切片索引，
     *    前端点击任一文件即可 0ms 呈现代码行级增删对比，绝无二次网络往返。
     */
    async getPrDetail(cwd, prNumber, repo) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        const num = Number(prNumber);
        if (!num || isNaN(num) || num <= 0) {
            return { ok: false, error: '缺少有效 PR 编号（必须为正整数）' };
        }
        const cleanRepo = this.normalizeRepoFullName(repo);
        if (cleanRepo === null) {
            return { ok: false, error: '非法仓库全名参数（仅允许 owner/repo 格式）' };
        }
        const viewArgs = [
            'pr',
            'view',
            String(num),
            '--json',
            // headRefOid/baseRefOid：分支会移动，SHA 才是可钉住的审查锚点（s7 §2.1）
            // changedFiles：`--json files` 在 100 条处静默截断，只有这个数字能判定「清单被截了」
            // headRepositoryOwner：`prDetail.headRepoOwner` 的取值来源（此前恒 undefined）
            'number,title,state,isDraft,url,createdAt,updatedAt,author,baseRefName,headRefName,headRefOid,baseRefOid,changedFiles,headRepositoryOwner,body,reviewDecision,statusCheckRollup,comments,reviews,files,additions,deletions',
        ];
        if (cleanRepo)
            viewArgs.push('-R', cleanRepo);
        const diffArgs = ['pr', 'diff', String(num)];
        if (cleanRepo)
            diffArgs.push('-R', cleanRepo);
        /**
         * 行级审查评论的抓取通道。
         *
         * 为什么单独走 API：`gh pr view --json comments` 只返回对话区（issue-level），
         * 挂在代码行上的 review comment 一条都拿不到。实测 cli/cli#14752 有 10 条
         * 行级评论而 `--json comments` 为零。
         */
        const fetchLineComments = async (fullName) => {
            if (!fullName)
                return [];
            const r = await this.run([`api`, `repos/${fullName}/pulls/${num}/comments?per_page=100`], { cwd: targetCwd, timeoutMs: 12_000 });
            if (!r.ok || !Array.isArray(r.data))
                return [];
            return r.data
                .filter((c) => c && typeof c.path === 'string')
                .map((c) => ({
                id: String(c.id ?? ''),
                path: String(c.path),
                line: typeof c.line === 'number' ? c.line : (typeof c.original_line === 'number' ? c.original_line : null),
                side: c.side ? String(c.side) : undefined,
                author: { login: String(c.user?.login || 'unknown') },
                body: String(c.body || ''),
                createdAt: String(c.created_at || ''),
            }));
        };
        // 本地可推导出仓库全名时就三路并发（UI 通常已传入 repo），
        // 推导不出则先用空结果占位，待 view 返回后从权威 url 补拉。
        const repoGuess = cleanRepo || (this.getRepoIdentityFromLocal(targetCwd)?.nameWithOwner || '');
        const [rView, rDiff, guessedLineComments] = await Promise.all([
            this.run(viewArgs, { cwd: targetCwd, timeoutMs: 15_000 }),
            // PR diff 走程序化消费通道（按文件切片，一次只渲染一个文件），
            // 不进入模型上下文，因此显式放宽 24KB 默认阈值——实测普通 PR 的
            // diff 已达 39KB，沿用默认会被静默截断，导致后半数文件点开皆空。
            this.run(diffArgs, {
                cwd: targetCwd,
                timeoutMs: 25_000,
                rawText: true,
                maxOutputChars: 2_000_000,
                maxOutputBytes: 8 * 1024 * 1024,
            }),
            // 第三路：行级审查评论。本地能推导仓库名时与上面两路并发，不增加串行等待。
            repoGuess ? fetchLineComments(repoGuess) : Promise.resolve([]),
        ]);
        if (!rView.ok || !rView.data) {
            return { ok: false, error: rView.error || `获取 PR #${num} 详情失败` };
        }
        const raw = rView.data;
        // 本地推不出仓库名（无 repo 参数且非 Git 目录）时，用 view 返回的权威 URL
        // 补拉一次行级评论。这是少见路径，多一次往返换来评论不丢，值得。
        let lineComments = guessedLineComments;
        if (!repoGuess) {
            const m = /github\.com\/([^/]+)\/([^/]+)\/pull\//i.exec(String(raw.url || ''));
            if (m)
                lineComments = await fetchLineComments(`${m[1]}/${m[2]}`);
        }
        const fullDiff = rDiff.ok ? (typeof rDiff.data === 'string' ? rDiff.data : rDiff.rawOutput || '') : '';
        const fileDiffs = splitUnifiedDiff(fullDiff);
        const files = Array.isArray(raw.files)
            ? raw.files.map((f) => ({
                path: String(f.path || ''),
                additions: Number(f.additions) || 0,
                deletions: Number(f.deletions) || 0,
                changeType: String(f.changeType || 'MODIFIED'),
            }))
            : [];
        /*
         * 三个截断字段各自回答一个不同问题，缺一不可（s7 §2.5）：
         * - changedFiles   ：仓库里这个 PR 到底改了多少个文件（权威总数）
         * - filesTruncated ：清单被 gh 的 100 条上限裁掉了吗（cli/cli#12522 静默截断）
         * - diffIncomplete ：清单里有、但切片里没有对应 diff 的文件（数据缺失，不是「没改动」）
         * 把三者混成一个布尔值，界面就只能说「可能不全」，用户无法判断该去做什么。
         */
        const changedFiles = Number(raw.changedFiles) || files.length;
        const filesTruncated = files.length < changedFiles;
        const diffIncomplete = files.some((f) => !fileDiffs[f.path]);
        const prDetail = {
            number: Number(raw.number) || num,
            title: String(raw.title || ''),
            state: (raw.state || 'OPEN').toUpperCase(),
            isDraft: Boolean(raw.isDraft),
            url: String(raw.url || ''),
            createdAt: String(raw.createdAt || ''),
            updatedAt: String(raw.updatedAt || ''),
            author: {
                login: String(raw.author?.login || 'ghost'),
                avatarUrl: raw.author?.avatarUrl ? String(raw.author.avatarUrl) : undefined,
            },
            headRefName: String(raw.headRefName || ''),
            baseRefName: String(raw.baseRefName || ''),
            headRefOid: raw.headRefOid ? String(raw.headRefOid) : undefined,
            baseRefOid: raw.baseRefOid ? String(raw.baseRefOid) : undefined,
            headRepoOwner: raw.headRepositoryOwner?.login ? String(raw.headRepositoryOwner.login) : undefined,
            body: String(raw.body || ''),
            reviewDecision: raw.reviewDecision ? String(raw.reviewDecision) : undefined,
            statusCheckRollup: raw.statusCheckRollup,
            additions: Number(raw.additions) || 0,
            deletions: Number(raw.deletions) || 0,
            files,
            changedFiles,
            ...(filesTruncated ? { filesTruncated: true } : {}),
            ...(diffIncomplete ? { diffIncomplete: true } : {}),
            comments: Array.isArray(raw.comments)
                ? raw.comments.map((c) => ({
                    id: String(c.id || ''),
                    author: {
                        login: String(c.author?.login || 'unknown'),
                        avatarUrl: c.author?.avatarUrl ? String(c.author.avatarUrl) : undefined,
                    },
                    authorAssociation: c.authorAssociation ? String(c.authorAssociation) : undefined,
                    body: String(c.body || ''),
                    createdAt: String(c.createdAt || ''),
                    url: String(c.url || ''),
                }))
                : [],
            reviews: Array.isArray(raw.reviews)
                ? raw.reviews.map((rv) => ({
                    id: String(rv.id || ''),
                    author: { login: String(rv.author?.login || 'unknown') },
                    state: String(rv.state || ''),
                    body: String(rv.body || ''),
                    submittedAt: String(rv.submittedAt || ''),
                }))
                : [],
            fileDiffs,
            lineComments,
            ...(rDiff.truncated ? { diffTruncated: true } : {}),
        };
        return { ok: true, data: prDetail };
    }
    /**
     * 提交带行级评注的 PR review（REST 通道）。
     *
     * 为什么必须走 REST：`gh pr review` 只有 `--approve/--request-changes/--comment`，
     * 没有任何行级参数（`gh pr review --help` 里 line/side/path 零命中）。行级评注
     * 的唯一入口是 `POST /repos/{owner}/{repo}/pulls/{n}/reviews` 的 `comments[]`。
     *
     * 为什么一次 review 一个请求（而不是逐条 `POST /pulls/{n}/comments`）：
     * 通知只发一轮，也避开 secondary rate limit 的「创建内容过快」判定。
     *
     * 422 降级：行级评注被拒（典型原因：该行不在 diff 的可评论侧，如纯删除行）
     * 时，把评注折叠进 review 正文重试一次。内容不能丢，但降级必须显式可见。
     */
    async createPrReview(cwd, repo, prNumber, input) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        const num = Number(prNumber);
        if (!num || isNaN(num) || num <= 0) {
            return { ok: false, error: '缺少有效 PR 编号（必须为正整数）' };
        }
        // 仓库名优先用显式参数；缺省时从本地 git remote 推导（与 getPrDetail 同一套规则）
        const cleanRepo = this.normalizeRepoFullName(repo);
        if (cleanRepo === null) {
            return { ok: false, error: '非法仓库全名参数（仅允许 owner/repo 格式）' };
        }
        const fullName = cleanRepo || this.getRepoIdentityFromLocal(targetCwd)?.nameWithOwner || '';
        if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(fullName)) {
            return { ok: false, error: '无法确定仓库全名：请传 repo 参数，或在 Git 仓库目录下调用' };
        }
        const built = buildPrReviewPayload(input);
        if (!built.ok || !built.payload) {
            return { ok: false, error: `评注参数校验未通过：\n- ${(built.errors || ['未知错误']).join('\n- ')}` };
        }
        const payload = built.payload;
        const endpoint = `repos/${fullName}/pulls/${num}/reviews`;
        const post = (body) => this.run(['api', '--method', 'POST', endpoint, '--input', '-'], {
            cwd: targetCwd,
            timeoutMs: 20_000,
            stdin: JSON.stringify(body),
        });
        const first = await post(payload);
        if (first.ok) {
            const data = first.data;
            return {
                ok: true,
                data: {
                    id: data?.id,
                    htmlUrl: data?.html_url,
                    state: data?.state,
                    submittedAt: data?.submitted_at,
                    // 逐条回传评论地址，供人复核「到底挂到了哪一行」
                    comments: Array.isArray(data?.comments)
                        ? data.comments.map((c) => ({
                            path: String(c?.path || ''),
                            line: typeof c?.line === 'number' ? c.line : undefined,
                            htmlUrl: c?.html_url ? String(c.html_url) : undefined,
                        }))
                        : [],
                },
            };
        }
        // 只在「行级评注被拒」时降级；403/404/网络错误原样抛出（降级也没用）
        const hasComments = Array.isArray(payload.comments) && payload.comments.length > 0;
        if (hasComments && isLineCommentRejected(first.error || '')) {
            const folded = foldCommentsIntoBody(payload.comments, payload.body);
            const retry = await post({ ...payload, body: folded, comments: undefined });
            // 把 GitHub 的原始拒绝原因带进说明里：否则用户只看到「已折叠进正文」，
            // 却不知道是「行不在 diff 可评论侧」还是「path 根本不存在」——两者处置完全不同。
            const why = String(first.error || '').replace(/\s+/g, ' ').trim().slice(0, 200);
            if (retry.ok) {
                const data = retry.data;
                return {
                    ok: true,
                    degraded: true,
                    degradedReason: `行级评注被 GitHub 拒绝（${why}），已折叠进 review 正文提交，内容未丢失。`,
                    data: { id: data?.id, htmlUrl: data?.html_url, state: data?.state, submittedAt: data?.submitted_at, comments: [] },
                };
            }
            return {
                ok: false,
                degraded: true,
                degradedReason: `行级评注被拒（${why}）后降级重试仍失败。`,
                error: retry.error || first.error,
            };
        }
        return { ok: false, error: first.error };
    }
    /**
     * 获取 Issue 完整详情（供 IssueDetailModal 在线查看消费）。
     *
     * 架构设计：
     * 1. 严格参数白名单（编号必须为正整数，repo 必须为 owner/repo 形态）——与
     *    getPrDetail 同一套规则，杜绝任何形式的命令/路径注入；
     * 2. 单次 `gh issue view --json` 往返即可拿到正文、评论时间线、里程碑与关联 PR，
     *    不拆成多路并发（Issue 没有 diff 这类重载荷，多开进程反而增加失败面）；
     * 3. 老版本 gh 遇未知字段会整体失败，因此保留 BASE 字段集降级链。
     */
    async getIssueDetail(cwd, issueNumber, repo) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        const num = Number(issueNumber);
        if (!num || isNaN(num) || num <= 0 || !Number.isInteger(num)) {
            return { ok: false, error: '缺少有效 Issue 编号（必须为正整数）' };
        }
        const cleanRepo = this.normalizeRepoFullName(repo);
        if (cleanRepo === null) {
            return { ok: false, error: '非法仓库全名参数（仅允许 owner/repo 格式）' };
        }
        const buildArgs = (fields) => {
            const args = ['issue', 'view', String(num), '--json', fields];
            if (cleanRepo)
                args.push('-R', cleanRepo);
            return args;
        };
        /**
         * 输出阈值必须显式放宽。
         *
         * 为什么：executor 默认 maxOutputChars=24000，实测含 149 条评论的 Issue
         * JSON 达 117KB；一旦被截断，run() 会跳过 JSON.parse，data 恒为 undefined，
         * 于是弹窗只能显示「元数据全空 + 零评论」的假详情——比报错更糟。
         * 放宽到 2M/8MB 与 getPrDetail 的 diff 通道同口径。
         */
        const execOpts = {
            cwd: targetCwd,
            timeoutMs: 20_000,
            maxOutputChars: 2_000_000,
            maxOutputBytes: 8 * 1024 * 1024,
        };
        let fieldsDegraded = false;
        let r = await this.run(buildArgs(ISSUE_DETAIL_FULL_FIELDS), execOpts);
        // 老版本 gh 会以 `Unknown JSON field: "closedAt"` 整体拒绝：
        // 这不是网络问题，也不该让整个功能不可用——退回长期稳定字段集重试一次。
        if (!r.ok && /Unknown JSON field/i.test(String(r.error || ''))) {
            fieldsDegraded = true;
            r = await this.run(buildArgs(ISSUE_DETAIL_BASE_FIELDS), execOpts);
        }
        if (!r.ok) {
            return { ok: false, error: r.error || `获取 Issue #${num} 详情失败` };
        }
        // 截断 / 解析失败都必须显式失败：静默返回空评论会被误读成「没有讨论」。
        if (r.truncated || !r.data || typeof r.data !== 'object') {
            return {
                ok: false,
                error: `Issue #${num} 的讨论内容过长，已超出插件单次读取上限。请在浏览器中查看完整讨论（${cleanRepo ? `https://github.com/${cleanRepo}/issues/${num}` : '仓库 Issues 页面'}）。`,
            };
        }
        const raw = r.data;
        const comments = Array.isArray(raw.comments)
            ? raw.comments.map((c) => ({
                id: String(c.id || ''),
                author: {
                    login: String(c.author?.login || 'ghost'),
                    avatarUrl: c.author?.avatarUrl ? String(c.author.avatarUrl) : undefined,
                },
                authorAssociation: c.authorAssociation ? String(c.authorAssociation) : undefined,
                body: String(c.body || ''),
                createdAt: String(c.createdAt || ''),
                url: String(c.url || ''),
                ...(c.isMinimized === true ? { isMinimized: true } : {}),
                ...(c.minimizedReason ? { minimizedReason: String(c.minimizedReason) } : {}),
                ...(c.includesCreatedEdit === true ? { includesCreatedEdit: true } : {}),
            }))
            : [];
        const body = String(raw.body || '');
        // 图片清单：正文 + 全部评论合并去重，与 github_issue(view_images) 同源
        const imageSources = [body];
        for (const c of comments)
            imageSources.push(c.body);
        const images = Array.from(new Set(imageSources.flatMap((b) => extractImageUrls(b))));
        const linkedPrs = Array.isArray(raw.closedByPullRequestsReferences)
            ? raw.closedByPullRequestsReferences
                .filter((p) => p && Number(p.number) > 0)
                .map((p) => {
                const repoName = p.repository?.name && p.repository?.owner?.login
                    ? `${p.repository.owner.login}/${p.repository.name}`
                    : undefined;
                return {
                    number: Number(p.number),
                    url: String(p.url || ''),
                    ...(repoName ? { repository: repoName } : {}),
                };
            })
            : [];
        const detail = {
            number: Number(raw.number) || num,
            title: String(raw.title || ''),
            state: String(raw.state || 'OPEN').toUpperCase() === 'CLOSED' ? 'CLOSED' : 'OPEN',
            stateReason: raw.stateReason ? String(raw.stateReason) : undefined,
            url: String(raw.url || ''),
            createdAt: String(raw.createdAt || ''),
            updatedAt: String(raw.updatedAt || ''),
            closedAt: raw.closedAt ? String(raw.closedAt) : undefined,
            author: {
                login: String(raw.author?.login || 'ghost'),
                avatarUrl: raw.author?.avatarUrl ? String(raw.author.avatarUrl) : undefined,
            },
            body,
            labels: Array.isArray(raw.labels)
                ? raw.labels.map((l) => ({
                    name: String(l.name || ''),
                    ...(l.color ? { color: String(l.color) } : {}),
                    ...(l.description ? { description: String(l.description) } : {}),
                }))
                : [],
            assignees: Array.isArray(raw.assignees)
                ? raw.assignees
                    .map((a) => ({ login: String(a.login || '') }))
                    .filter((a) => a.login)
                : [],
            ...(raw.milestone && raw.milestone.title
                ? {
                    milestone: {
                        ...(typeof raw.milestone.number === 'number' ? { number: raw.milestone.number } : {}),
                        title: String(raw.milestone.title),
                        ...(raw.milestone.dueOn ? { dueOn: String(raw.milestone.dueOn) } : {}),
                    },
                }
                : {}),
            ...(raw.isPinned === true ? { isPinned: true } : {}),
            ...(raw.issueType?.name ? { issueType: String(raw.issueType.name) } : {}),
            comments,
            linkedPrs,
            ...(raw.subIssuesSummary && typeof raw.subIssuesSummary.total === 'number'
                ? {
                    subIssues: {
                        completed: Number(raw.subIssuesSummary.completed) || 0,
                        total: Number(raw.subIssuesSummary.total) || 0,
                    },
                }
                : {}),
            images,
            ...(fieldsDegraded ? { fieldsDegraded: true } : {}),
        };
        return { ok: true, data: detail };
    }
    /**
     * 详情类接口的仓库参数归一化（PR / Issue / Run 共用）。
     *
     * 返回 `''` = 未传（由本地 remote 决定）；返回 `null` = 非法。
     *
     * 为什么要收编三处各自的校验：历史实现各写一份正则，只有 `setDefaultRepo` 额外
     * 拒绝 `-` 开头与 `..`，其余靠「恒以 `-R <value>` 成对传入」兜底（复核报告 C-13）。
     * 「成对传入所以安全」是当前调用形状的安全，不是接口的安全——多一处调用方就多
     * 一次赌。统一到这里后，`-` 开头/`..`/反斜杠在任何详情入口都进不来。
     */
    normalizeRepoFullName(repo) {
        const clean = typeof repo === 'string' ? repo.trim() : '';
        if (!clean)
            return '';
        if (clean.startsWith('-') || clean.includes('..') || clean.includes('\\'))
            return null;
        if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(clean))
            return null;
        return clean;
    }
    /**
     * 解析"这次调用针对哪个仓库"：显式 `repo` 优先，没传则取本地 git 身份。
     *
     * 为什么要有这个公开入口：审核阶段取目标信息（`main.ts` 的 `fetchTarget`）需要仓库全名，
     * 而 `normalizeRepoFullName` 是 private —— 它头上的注释写明"多一处调用方就多一次赌"，
     * 所以不在外面复制正则，而是从里面开一个口。两处都没有 / 显式非法 → `undefined`（不猜）。
     * 同步、不 spawn `gh`（`getRepoIdentityFromLocal` 只读 `.git/config`）。
     */
    resolveRepoFullName(explicit, cwd) {
        const clean = this.normalizeRepoFullName(explicit);
        if (clean === null)
            return undefined;
        if (clean)
            return clean;
        return this.getRepoIdentityFromLocal(cwd)?.nameWithOwner ?? undefined;
    }
    /**
     * 获取单次 Actions Run 的完整详情（run + jobs + steps）。
     *
     * 架构设计：
     * 1. **run_id 只认纯数字**。它会被当作 `gh run view` 的位置参数拼进 argv，
     *    不做白名单就等于把「用参数值注入 flag」这条已知缺陷（复核报告 C-01）
     *    复制到新通道——`--web`、`--log` 都能冒充编号。
     * 2. 单次往返拿全：`jobs` 里已经包含 steps 树，没有需要并行拉取的第二路。
     * 3. **日志不在这里拉**。实测单次失败日志 4–40 秒（本机代理下还直接连接重置），
     *    挂在详情上等于让弹窗首屏去赌网络；日志走 getRunLogExcerpts() 按需拉。
     */
    async getRunDetail(cwd, runId, repo) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        const id = String(runId ?? '').trim();
        if (!/^\d+$/.test(id) || Number(id) <= 0) {
            return { ok: false, error: '缺少有效 Run ID（必须为正整数）' };
        }
        const cleanRepo = this.normalizeRepoFullName(repo);
        if (cleanRepo === null) {
            return { ok: false, error: '非法仓库全名参数（仅允许 owner/repo 格式）' };
        }
        const buildArgs = (fields) => {
            const args = ['run', 'view', id, '--json', fields];
            if (cleanRepo)
                args.push('-R', cleanRepo);
            return args;
        };
        /**
         * 输出阈值必须显式放宽。
         *
         * 为什么：矩阵构建的 jobs 数组动辄上百个 job、每个十几步，JSON 轻松过 100KB；
         * 沿用默认 24KB 会跳过 JSON.parse，data 恒为 undefined，于是弹窗渲染出
         * 「元数据全空 + 零 job」的假详情——比报错更糟（同 getIssueDetail 的教训）。
         */
        const execOpts = {
            cwd: targetCwd,
            timeoutMs: 20_000,
            maxOutputChars: 2_000_000,
            maxOutputBytes: 8 * 1024 * 1024,
        };
        let fieldsDegraded = false;
        let r = await this.run(buildArgs(RUN_DETAIL_FULL_FIELDS), execOpts);
        if (!r.ok && /Unknown JSON field/i.test(String(r.error || ''))) {
            fieldsDegraded = true;
            r = await this.run(buildArgs(RUN_DETAIL_BASE_FIELDS), execOpts);
        }
        if (!r.ok) {
            return { ok: false, error: r.error || `获取 Run #${id} 详情失败` };
        }
        // 截断 / 解析失败必须显式失败：渲染空 jobs 会被读成「这次运行没有 job」
        if (r.truncated || !r.data || typeof r.data !== 'object') {
            const link = cleanRepo ? `https://github.com/${cleanRepo}/actions/runs/${id}` : '仓库的 Actions 页面';
            return {
                ok: false,
                error: `Run #${id} 的 job 清单过长，已超出插件单次读取上限。请在浏览器中查看完整运行（${link}）。`,
            };
        }
        const raw = r.data;
        const jobs = Array.isArray(raw.jobs)
            ? raw.jobs
                .filter((j) => j && (j.databaseId || j.name))
                .map((j) => {
                const steps = Array.isArray(j.steps)
                    ? j.steps
                        .filter((s) => s && typeof s === 'object')
                        .map((s) => ({
                        number: Number(s.number) || 0,
                        name: String(s.name || ''),
                        status: String(s.status || ''),
                        ...(s.conclusion ? { conclusion: String(s.conclusion) } : {}),
                        ...(s.startedAt ? { startedAt: String(s.startedAt) } : {}),
                        ...(s.completedAt ? { completedAt: String(s.completedAt) } : {}),
                    }))
                    : [];
                return {
                    databaseId: Number(j.databaseId) || 0,
                    name: String(j.name || '未命名 job'),
                    status: String(j.status || ''),
                    ...(j.conclusion ? { conclusion: String(j.conclusion) } : {}),
                    ...(j.startedAt ? { startedAt: String(j.startedAt) } : {}),
                    ...(j.completedAt ? { completedAt: String(j.completedAt) } : {}),
                    ...(j.url ? { url: String(j.url) } : {}),
                    steps,
                };
            })
            : [];
        // 失败口径只算一次，UI 直接消费（避免前端再推导出第二套口径）
        const failedJobs = jobs.filter((j) => j.conclusion === 'failure').length;
        const failedSteps = jobs.reduce((sum, j) => sum + j.steps.filter((s) => s.conclusion === 'failure').length, 0);
        const detail = {
            runId: Number(raw.databaseId) || Number(id),
            ...(typeof raw.attempt === 'number' && raw.attempt > 0 ? { attempt: raw.attempt } : {}),
            name: String(raw.name || raw.workflowName || `Run ${id}`),
            ...(raw.displayTitle ? { displayTitle: String(raw.displayTitle) } : {}),
            status: String(raw.status || ''),
            ...(raw.conclusion ? { conclusion: String(raw.conclusion) } : {}),
            ...(raw.event ? { event: String(raw.event) } : {}),
            ...(raw.headBranch ? { headBranch: String(raw.headBranch) } : {}),
            ...(raw.headSha ? { headSha: String(raw.headSha) } : {}),
            url: String(raw.url || ''),
            createdAt: String(raw.createdAt || ''),
            ...(raw.startedAt ? { startedAt: String(raw.startedAt) } : {}),
            updatedAt: String(raw.updatedAt || ''),
            ...(raw.workflowName ? { workflowName: String(raw.workflowName) } : {}),
            jobs,
            failedJobs,
            failedSteps,
            ...(fieldsDegraded ? { fieldsDegraded: true } : {}),
        };
        return { ok: true, data: detail };
    }
    /**
     * 按需拉取失败日志并压成纯文本摘要（供 Run 详情弹窗消费）。
     *
     * 与 github_run(log_failed) 的关系：同一份 `--log-failed` 原始输出、同一套锚点
     * 萃取与尾部回退，只是排版不同（弹窗要的是 `<pre>` 纯文本，不是 Markdown）。
     *
     * 为什么逐 job 拉而不是整 run 一次拉：`gh run view --log-failed` 会把**整次运行**
     * 的日志包都下载下来再过滤，矩阵构建下等于为了一个失败 job 拖几十 MB；`-j <jobId>`
     * 是 gh 支持的定向形态（见 `gh run view --help`），失败 job 通常只有 1–3 个。
     *
     * 为什么单个 job 失败仍返回 ok:true：部分成功比整体失败有用——已拿到的块照常展示，
     * 失败的那个进 errors[] 并在界面上显式可重试。只有参数非法才是 ok:false。
     */
    async getRunLogExcerpts(cwd, runId, jobIds, repo, 
    /**
     * 本批日志的总预算（毫秒，默认 `RUN_LOG_TOTAL_BUDGET_MS`）。
     *
     * 为什么需要：单 job 超时 60s × 最多 3 个串行 = 最坏 180s。这个调用挂在 HTTP
     * 路由上，而宿主 WebServer 是全 GUI 共享的——一次点击占住三分钟不可接受。
     * 超预算的 job 进 `errors[]`（显式、可单独重试），而不是让连接一直挂着。
     * 允许外部传入只为可测：传 0 能验证「超预算」分支而不必真的等待。
     */
    opts = {}) {
        const targetCwd = this.resolveWorkspaceCwd(cwd);
        const id = String(runId ?? '').trim();
        if (!/^\d+$/.test(id) || Number(id) <= 0) {
            return { ok: false, error: '缺少有效 Run ID（必须为正整数）' };
        }
        const cleanRepo = this.normalizeRepoFullName(repo);
        if (cleanRepo === null) {
            return { ok: false, error: '非法仓库全名参数（仅允许 owner/repo 格式）' };
        }
        const wanted = Array.from(new Set((Array.isArray(jobIds) ? jobIds : [])
            .map((v) => String(v ?? '').trim())
            .filter((v) => /^\d+$/.test(v) && Number(v) > 0)));
        if (wanted.length === 0) {
            return { ok: false, error: '缺少有效 job_id（必须为正整数，最多 3 个）' };
        }
        // 超上限必须显式拒绝：静默 slice 会让调用方以为 5 个 job 的日志都拉了，
        // 与仓库自己立的「截断必须可见」纪律（filesTruncated / totalUnknown）相悖。
        if (wanted.length > RUN_LOG_MAX_JOBS) {
            return {
                ok: false,
                error: `一次最多拉取 ${RUN_LOG_MAX_JOBS} 个 job 的失败日志（本次请求 ${wanted.length} 个）。请分批重试，或直接在 GitHub 查看完整日志。`,
            };
        }
        // 名字从详情树里取（job id → 名称）。取不到不影响拉日志，但**必须显式标注**：
        // 名字退化成 `job #111` 是可见的降级，不能让它悄悄发生（本仓的降级纪律）。
        const detail = await this.getRunDetail(targetCwd, id, cleanRepo || undefined).catch((err) => {
            if (isAbortError(err) || currentAbortSignal()?.aborted)
                throw toAbortError(currentAbortSignal(), err);
            return null;
        });
        const nameById = new Map();
        for (const job of detail && detail.ok && detail.data ? detail.data.jobs : []) {
            if (job.databaseId > 0)
                nameById.set(job.databaseId, job.name);
        }
        const namesUnavailable = wanted.some((jobId) => !nameById.has(Number(jobId)));
        const jobs = [];
        const errors = [];
        // 总预算：3 个 job 各 60s 串行会把一条 HTTP 请求拖到 180s（见方法注释）
        const budget = Number.isFinite(opts.totalBudgetMs)
            ? Math.max(0, Math.floor(opts.totalBudgetMs))
            : RUN_LOG_TOTAL_BUDGET_MS;
        const deadline = Date.now() + budget;
        // 串行而非并发：每次都是一次整包下载，并发只会同时挤爆代理与 gh 缓存目录
        for (const jobId of wanted) {
            const jobName = nameById.get(Number(jobId)) || `job #${jobId}`;
            // 定向日志通道：`-j <jobId> --log-failed` 只下这个 job 的失败步骤日志
            const logArgs = ['run', 'view', id, '-j', jobId, '--log-failed'];
            if (cleanRepo)
                logArgs.push('-R', cleanRepo);
            // 预算在**每次**调用前重算：前一个 job 慢，后面的就该直接判超预算而不是再赌一次
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                errors.push({
                    jobName,
                    error: `超出本批日志总预算（${Math.round(budget / 1000)}s），该 job 未拉取。请单独重试。`,
                });
                continue;
            }
            const res = await this.run(logArgs, {
                cwd: targetCwd,
                // 单个 job 最多 60s，但绝不越过本批总预算
                timeoutMs: Math.min(60_000, remaining),
                rawText: true,
                maxOutputChars: 2_000_000,
                maxOutputBytes: 8 * 1024 * 1024,
            });
            if (!res.ok) {
                const friendly = interpretRunLogError(String(res.error || ''), id);
                if (friendly) {
                    // 确定性结论（该 job 没有失败步骤 / 缓存目录无权限）不是故障，进正文而非 errors
                    jobs.push({ jobId: Number(jobId), jobName, excerpt: friendly, truncated: false });
                }
                else {
                    errors.push({ jobName, error: String(res.error || '日志拉取失败').trim().slice(0, 400) });
                }
                continue;
            }
            const built = buildPlainFailureExcerpt(res.rawOutput || '', {
                budget: RUN_LOG_BUDGET_CHARS,
                truncated: Boolean(res.truncated),
            });
            jobs.push({ jobId: Number(jobId), jobName, excerpt: built.text, truncated: built.truncated });
        }
        const data = {
            runId: Number(id),
            jobs,
            ...(errors.length > 0 ? { errors } : {}),
            ...(namesUnavailable ? { namesUnavailable: true } : {}),
            fetchedAt: new Date().toISOString(),
        };
        return { ok: true, data };
    }
    /** 生成当前操作系统平台的推荐安装引导与命令 */
    getPlatformInstallGuide() {
        return getPlatformInstallGuide();
    }
    /**
     * 纯本地检测宿主机 GitHub CLI 配置文件中是否存在已配置的账号凭据。
     * 零子进程、零网络往返，毫秒级读取，专供断网与网络卡顿时的 Fail-Safe 容灾降级。
     */
    checkLocalGhCredential() {
        try {
            const candidates = [];
            if (process.platform === 'win32') {
                const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
                candidates.push(path.join(appData, 'GitHub CLI', 'hosts.yml'));
            }
            candidates.push(path.join(os.homedir(), '.config', 'gh', 'hosts.yml'));
            for (const file of candidates) {
                if (fs.existsSync(file)) {
                    const content = fs.readFileSync(file, 'utf8');
                    // 匹配 hosts.yml 中的 user: xxx 或 users:\n  xxx:
                    const userMatch = content.match(/user:\s*([A-Za-z0-9_-]+)/i) || content.match(/users:\s*[\r\n]+\s+([A-Za-z0-9_-]+):/i);
                    const hasOauth = content.includes('oauth_token') || content.includes('users:');
                    if (userMatch || hasOauth) {
                        return {
                            user: userMatch ? userMatch[1] : undefined,
                            hasToken: true,
                        };
                    }
                }
            }
        }
        catch { }
        return null;
    }
    /**
     * 实际执行认证探测并解析结果，不含外部缓存逻辑。
     * 解耦本地安装态、本地凭据态与网络可达态：
     * 1. 安装态通过 getGhVersion 本地轻量确认，网络超时/断网绝不篡改 installed 结论；
     * 2. 本地凭据通过 checkLocalGhCredential 读取，断网时仍可识别人类账号；
     * 3. 精准分流网络超时/异常（networkError）与真正的未认证（explicitLoggedOut）。
     */
    async probeAuth(cwd) {
        // 1. 本地安装态先行探测（纯本地进程调用，零网络依赖）
        const version = await this.getGhVersion().catch((err) => {
            if (isAbortError(err) || currentAbortSignal()?.aborted)
                throw toAbortError(currentAbortSignal(), err);
            return null;
        });
        const isInstalledLocally = Boolean(version);
        // 2. 本地已存登录凭据探测（纯本地文件读取，零网络依赖）
        const localCred = this.checkLocalGhCredential();
        // 3. 执行 gh auth status 校验远端有效性
        const res = await this.run(['auth', 'status'], { cwd, timeoutMs: 10_000, rawText: true });
        const raw = (res.rawOutput || '') + '\n' + (res.error || '');
        // 4. 精准网络异常特征检测（超时、DNS解析失败、代理拒绝、连接重置）
        const isTimeout = Boolean(res.error && (res.error.includes('执行超时') || res.error.includes('timed out')));
        const isNetworkError = isTimeout || /dial\s+tcp|connectex|connection\s+refused|lookup\s+api\.github\.com|getaddrinfow|TLS\s+handshake|proxyconnect|network\s+is\s+unreachable|i\/o\s+timeout/i.test(raw);
        // 5. 显式未登录特征（必须排除网络错误干扰，仅在无网络问题且 CLI 明确指示未登录时成立）
        const isExplicitlyLoggedOut = !isNetworkError && (/not\s+logged\s+in/i.test(raw) ||
            raw.includes('gh auth login') ||
            raw.includes('authentication required') ||
            raw.includes('No accounts found'));
        // 6. 成功登录特征判定
        const hasLoggedInFlag = /logged\s+in\s+to/i.test(raw) || raw.includes('✓') || raw.includes('√');
        const hasActiveFlag = /active\s+account:\s*true/i.test(raw);
        const hasTokenFlag = raw.includes('Token:') || raw.includes('Token scopes:');
        const accountMatch = raw.match(/account\s+([A-Za-z0-9_-]+)/i);
        const hasAccount = Boolean(accountMatch && accountMatch[1] && accountMatch[1].toLowerCase() !== 'none');
        // 7. 安装状态结论：若本地版本已确认，或者命令返回了非 ENOENT 的输出，必然已安装
        const isNotInstalled = !isInstalledLocally && Boolean(res.error && (res.error.includes('系统未检测到 GitHub CLI') || res.error.includes('ENOENT')));
        const installed = isInstalledLocally || !isNotInstalled;
        if (!installed) {
            return {
                installed: false,
                loggedIn: false,
                platform: process.platform,
                installGuide: this.getPlatformInstallGuide(),
                raw: res.error,
            };
        }
        // 8. 网络异常处理：绝不能把网络超时/断网归咎为“未登录”或“未安装”
        if (isNetworkError) {
            const errorReason = isTimeout
                ? '连接 GitHub API 超时 (10 秒)。请检查网络连通性或代理配置。'
                : '无法连接至 GitHub 服务器（网络波动或被系统代理阻断）。';
            return {
                installed: true,
                // 若本地确认有配置好的账号，保持 loggedIn 为 true（Fail-Safe 容灾），并标记 networkError
                loggedIn: Boolean(localCred?.hasToken || hasLoggedInFlag),
                user: localCred?.user || (accountMatch ? accountMatch[1] : undefined),
                host: 'github.com',
                platform: process.platform,
                networkError: true,
                networkErrorReason: errorReason,
                hasLocalToken: Boolean(localCred?.hasToken),
                raw,
            };
        }
        const loggedIn = !isExplicitlyLoggedOut && (hasLoggedInFlag || hasActiveFlag || (hasTokenFlag && hasAccount));
        if (!loggedIn) {
            return {
                installed: true,
                loggedIn: false,
                platform: process.platform,
                raw,
            };
        }
        // 解析用户名
        let user = localCred?.user;
        if (accountMatch) {
            user = accountMatch[1];
        }
        // 解析 Token scopes
        let scopes;
        const scopesMatch = raw.match(/Token scopes:\s*([^\r\n]+)/i);
        if (scopesMatch) {
            scopes = scopesMatch[1]
                .split(',')
                .map((s) => s.replace(/['"`]/g, '').trim())
                .filter(Boolean);
        }
        return {
            installed: true,
            loggedIn: true,
            platform: process.platform,
            user,
            host: 'github.com',
            activeAccount: raw.includes('Active account: true'),
            scopes,
            raw,
        };
    }
    /**
     * 从 `refs/remotes/<remote>/HEAD` 符号引用中读取仓库默认分支。
     *
     * 为什么只认这一个来源（其余全部实测排除）：
     *   - `packed-refs` 只存具体 sha，不含 symbolic ref —— 读不到；
     *   - 当前 HEAD 指向的是**用户 checkout 的分支**，不是仓库默认分支，语义错误；
     *   - 猜 main/master —— 无依据，宁可回落固定值也不猜。
     *
     * @returns 分支名；文件不存在（未 fetch 过）或内容不是符号引用时返回 null，
     *          由调用方回落到既有默认值（保持原有行为，不引入新错误）
     */
    readDefaultBranchFromRef(remoteName, cwd) {
        try {
            const info = this.resolveGitDirInfo(cwd);
            if (!info)
                return null;
            // refs 存放在共享目录（worktree 与主仓库共用），已实测
            const headRefPath = path.join(info.commonDir, 'refs', 'remotes', remoteName, 'HEAD');
            if (!fs.existsSync(headRefPath))
                return null;
            const raw = fs.readFileSync(headRefPath, 'utf8');
            // 内容形如 `ref: refs/remotes/origin/main`
            const m = /^\s*ref:\s*refs\/remotes\/[^/]+\/(.+?)\s*$/m.exec(raw);
            return m ? m[1] : null;
        }
        catch {
            return null;
        }
    }
    /**
     * 解析工作区真实的 git 目录的**两个**路径：局部目录与共享仓库目录。
     *
     * 为什么必须分开：worktree 的 `HEAD` 在局部目录（`.git/worktrees/<name>/HEAD`），
     * 而 `config` 在共享目录（`commondir` 指向处）。只解析其中一个必然读错：
     *   - 只读局部 → 找不到 config（remote 配置在共享目录）
     *   - 只读共享 → 拿到**主工作树**的分支名，进而按错误分支查 `branch.*.remote`
     *
     * 实测：主工作树 HEAD 是 `ref: refs/heads/master`，worktree 的是 `ref: refs/heads/feat`。
     *
     * 常规仓库两者指向同一目录。
     *
     * @returns 两个绝对路径；非 Git 目录/指针不可解析时返回 null（绝不抛错）
     */
    resolveGitDirInfo(cwd) {
        const targetCwd = cwd || this.resolveWorkspaceCwd();
        try {
            const dotGit = path.join(targetCwd, '.git');
            if (!fs.existsSync(dotGit))
                return null;
            const st = fs.statSync(dotGit);
            if (st.isDirectory())
                return { localDir: dotGit, commonDir: dotGit };
            if (!st.isFile())
                return null;
            // worktree/submodule：.git 是文本文件，内容形如 `gitdir: C:/repo/.git/worktrees/wt`
            const pointer = fs.readFileSync(dotGit, 'utf8');
            const m = /^\s*gitdir:\s*(.+?)\s*$/m.exec(pointer);
            if (!m)
                return null;
            const gitDirRaw = m[1].replace(/[\\/]+$/, '');
            const localDir = path.isAbsolute(gitDirRaw) ? path.normalize(gitDirRaw) : path.resolve(targetCwd, gitDirRaw);
            if (!fs.existsSync(localDir))
                return null;
            // worktree：<localDir>/commondir 记录共享仓库目录（相对 localDir）
            const commonDirFile = path.join(localDir, 'commondir');
            if (fs.existsSync(commonDirFile)) {
                try {
                    const rel = fs.readFileSync(commonDirFile, 'utf8').trim();
                    if (rel) {
                        const common = path.resolve(localDir, rel);
                        if (fs.existsSync(path.join(common, 'config')))
                            return { localDir, commonDir: common };
                    }
                }
                catch {
                    // commondir 读失败 → 退回 localDir（至少还能读到局部配置）
                }
            }
            return { localDir, commonDir: localDir };
        }
        catch {
            return null;
        }
    }
    /**
     * 解析工作区真实的 git 目录（共享仓库目录）。
     * 薄封装自 resolveGitDirInfo：读 `config` 的场景（远程指纹）只需要共享目录。
     */
    resolveGitDirPath(cwd) {
        return this.resolveGitDirInfo(cwd)?.commonDir ?? null;
    }
    /**
     * remote 配置指纹：全部 remote url 去重、排序、拼接后取 SHA-256 前 12 位。
     *
     * 为什么不用身份解析做缓存失效判定：身份解析要回答「变成了什么」，
     * 一旦解析器对某种 config 布局有偏差（如双 remote 时取错 remote 段），
     * 比对就永远失配——缓存再也不命中，每次请求都重拉全部 gh 子进程。
     * 指纹只回答「变了没有」，不依赖任何语义理解，因此对该类偏差免疫。
     *
     * 反例（实测）：`git remote rename origin upstream` 后 `git remote add origin <fork>`，
     * config 里 upstream 段排在 origin 段前，取「第一个 github.com 匹配」会拿到上游，
     * 而 git 权威解析（branch.<name>.remote → origin）拿到的是 fork。
     *
     * @returns 12 位十六进制指纹；仅当「非 Git 目录 / config 不可读」时返回 null
     *          （调用方据此保守判定为「未变更」，绝不因探测失败误清空缓存）。
     *          注意：**config 可读但没有任何 remote 时返回的是空集合的哈希，不是 null**——
     *          「仓库没有远程」是一个确定事实，它与「读不到配置」必须区分开：
     *          否则用户删光 remote 后指纹恒为 null，旧快照再也无法失效。
     */
    getRemoteFingerprint(cwd) {
        try {
            const gitDir = this.resolveGitDirPath(cwd);
            if (!gitDir)
                return null;
            const configPath = path.join(gitDir, 'config');
            if (!fs.existsSync(configPath))
                return null;
            const urls = parseRemoteUrls(fs.readFileSync(configPath, 'utf8'));
            // 排序后拼接：remote 数量、书写顺序、命名方式都不影响指纹——
            // 只有「url 集合本身」变化才会改变指纹，这正是「配置变没变」的定义。
            // 空集合同样参与哈希（得到空串的 SHA-256 前缀），语义是「已读、无 remote」，
            // 与读取失败的 null 是两回事。
            const normalized = [...urls].sort().join('\n');
            return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 12);
        }
        catch {
            return null;
        }
    }
    /**
     * 读取并解析工作区的 git 远程视图（`.git/config` + `HEAD`）。
     * 内部方法：把「两个路径各读哪个文件」的细节收敛在一处，
     * 避免各调用点自己拼路径读错 worktree 的文件。
     */
    readParsedGitConfig(cwd) {
        const info = this.resolveGitDirInfo(cwd);
        if (!info)
            return null;
        try {
            const configPath = path.join(info.commonDir, 'config');
            if (!fs.existsSync(configPath))
                return null;
            const configText = fs.readFileSync(configPath, 'utf8');
            // HEAD 必须从 localDir 读：worktree 下 commonDir/HEAD 是主工作树的分支名
            const headPath = path.join(info.localDir, 'HEAD');
            const headText = fs.existsSync(headPath) ? fs.readFileSync(headPath, 'utf8') : null;
            return parseGitConfig(configText, headText);
        }
        catch {
            return null;
        }
    }
    /**
     * 仅从本地 `.git/config` 解析仓库身份，绝不发起网络请求。
     *
     * 为什么需要它：全局驾驶舱要为每个工作区认识别仓库，而 getRepoMetadata 会调用
     * `gh repo view` 走网络。实测 5 个工作区时该端点冷启动 20.5 秒，其中绝大部分耗在这 5 次
     * 网络往返上——而有界并发根本救不了它，因为瓶颈是网络延迟而不是进程排队。
     * 工作区矩阵只需要「这个目录属于哪个仓库」这一身份信息，本地 .git/config 已经完整具备，
     * 描述/star 数等富字段是当前仓库详情才需要的。这一步把每个工作区从 1 次网络往返降为 0。
     *
     * 解析口径与 git 一致（三级回落），不再「取 config 里第一个 github.com 匹配」——
     * 后者在 `git remote rename origin upstream` + `add origin <fork>` 的布局下会取到上游，
     * 而 git 认的是 origin（实测）。
     */
    getRepoIdentityFromLocal(cwd) {
        const cfg = this.readParsedGitConfig(cwd);
        if (!cfg)
            return null;
        const layout = classifyRepoLayout(cfg);
        /**
         * 按布局分类选目标 remote —— 与 `.git/config` 书写顺序无关。
         *
         * github-only  ：完全按 git 规则（branch.<当前分支>.remote → origin → 首个）
         * github-mixed ：git 选中的不是 GitHub → 在 GitHub remote 中按
         *                origin 优先 → 名字字典序（pickGithubRemote）
         * 其余          ：无 GitHub remote，返回 null，不猜测
         */
        let target = null;
        if (layout === 'github-only') {
            target = resolveRemoteTarget(cfg);
        }
        else if (layout === 'github-mixed') {
            target = pickGithubRemote(cfg);
        }
        if (!target)
            return null;
        const gh = parseGithubUrl(target.url);
        if (!gh)
            return null;
        const nameWithOwner = `${gh.owner}/${gh.repo}`;
        return {
            nameWithOwner,
            name: gh.repo,
            owner: gh.owner,
            // 默认分支：从该 remote 的 HEAD 符号引用推断，读不到才回落 'main'
            defaultBranch: this.readDefaultBranchFromRef(target.name, cwd) || 'main',
            description: '',
            isPrivate: false,
            url: `https://github.com/${nameWithOwner}`,
            layout,
        };
    }
    /**
     * 获取当前目录（工作区）关联的远程仓库元数据
     * 采用 gh repo view + 本地 git remote 双保险机制，彻底杜绝已配置远程却误判未关联的问题
     */
    async getRepoMetadata(cwd, sessionId) {
        const targetCwd = this.resolveWorkspaceCwd(cwd, sessionId);
        // 绝对前置门禁：当前目录若自身不存在 .git 目录，铁证如山判定为未关联本地 Git 仓库
        // 直接返回 null，杜绝一切在非 Git 目录误报关联的可能！
        if (!hasGitDir(targetCwd)) {
            return null;
        }
        // 1. 优先尝试由 gh 直接根据当前上下文识别
        const res = await this.run(['repo', 'view', '--json', REPO_VIEW_FIELDS], { cwd: targetCwd, timeoutMs: 10_000 });
        if (res.ok && res.data && res.data.nameWithOwner) {
            return mapRepoMetadata(res.data);
        }
        // 2. 原生文件解析：走与 getRepoIdentityFromLocal 完全相同的解析器
        //    （0 子进程开销、免疫沙箱 EPERM）。
        //    为什么不再自己写一份正则：两处各维护一份必然漂移，且旧正则
        //    「取第一个 github.com 匹配」在多 remote 布局下会取到上游仓库。
        const local = this.getRepoIdentityFromLocal(targetCwd);
        if (local) {
            const { nameWithOwner } = local;
            // 使用精确的 owner/repo 向 gh 获取元数据（显式传参，不依赖无上下文的探测）
            const directRes = await this.run(['repo', 'view', nameWithOwner, '--json', REPO_VIEW_FIELDS], {
                cwd: targetCwd,
                timeoutMs: 10_000,
            });
            if (directRes.ok && directRes.data && directRes.data.nameWithOwner) {
                return mapRepoMetadata(directRes.data, nameWithOwner);
            }
            // 若离线或网络受限，由本地 git remote 配置兜底返回。
            // 注意：此处不带 isFork / parent / viewerPermission —— 离线无从得知，绝不猜测。
            return {
                ...local,
                description: '已成功关联本地 Git 远程仓库',
            };
        }
        return null;
    }
}
