import type { IssueCategory, IssueStats } from '../types.js';
import type { CacheRegistry } from '../cache.js';
/**
 * 依据当前登录账号判定 Issue 的归属身份维度 (可多选):
 * - reported: 用户提起的 (属于当前账号名下仓库，但作者不是本人)
 * - assigned: 被分配的 (指派列表中包含当前账号)
 * - created: 我创建的 (作者是当前账号)
 *
 * 为什么这样划分：
 * 在真实工程实践中，Maintainer 不仅要关注自己创建的任务，更要对社区/用户提交的 Bug 反馈负责，
 * 同时还要处理他人指派的待办任务。这三个维度互补且可能重叠。
 */
export declare function resolveIssueCategories(issue: {
    author?: {
        login?: string;
    } | null;
    assignees?: Array<{
        login?: string;
    }> | null;
    repository?: {
        nameWithOwner?: string;
    } | null;
}, currentUser?: string, explicitRepoOwner?: string): IssueCategory[];
export declare function calculateIssueStats(issues: Array<{
    categories?: IssueCategory[];
}>): IssueStats;
/** path.basename 在空串/异常输入上会抛错，工作区路径来自磁盘文件，必须防御 */
export declare function basenameSafe(p: string): string;
/**
 * 由用户配置推导全局驾驶舱的缓存时长。
 * 抽成导出的纯函数：TTL 的推导规则是测试断言的对象，埋在闭包里就只能靠猜。
 */
export declare function globalCacheTtlMs(cacheTtlMs: number): number;
/** open_browser 只允许 http/https，杜绝 file:// 与自定义协议被当作打开目标 */
export declare function isSafeExternalUrl(raw: unknown): raw is string;
/** JSON 响应统一出口：no-store 防代理/浏览器缓存干扰面板数据新鲜度语义 */
export declare function sendJson(res: any, status: number, data: any): void;
/**
 * 读取并解析请求 JSON body（带默认 256KB 上限防护）。
 * 集中处理超限/畸形 JSON 的错误语义，避免每个 handler 复制流收集样板。
 */
export declare function readJsonBody(req: any, maxBytes?: number): Promise<any>;
/**
 * 本地 HTTP 写端点的跨站门禁。
 *
 * 威胁模型（写准，别夸大）：防的是「任意网页用 simple request 打本地端口」这一类
 * CSRF——`Content-Type: text/plain` 的跨站 POST 不触发预检，浏览器会照发。
 * **不防 DNS rebinding**：攻击者页面若与目标同 host 名，`Origin === Host` 就成立。
 * 真正挡住 rebinding 需要校验 Host 白名单或引入 token，属另一件事。
 *
 * 两道门：
 *   1) `Origin` 必须为空（同源导航或非浏览器客户端）或与 `Host` 同源；
 *   2) 需要读 JSON body 的端点额外要求 media type 恰为 `application/json`
 *      ——它不在 simple request 白名单里，浏览器会强制先发预检。
 *
 * 为什么允许 Origin 为空：同源 fetch 在部分场景下不带 Origin，非浏览器客户端
 * （curl / 脚本）也不带。这两类不构成跨站威胁，拦掉只会误伤自家前端。
 */
export declare function guardLocalWrite(req: any, res: any, opts?: {
    requireJson?: boolean;
}): boolean;
/** 各路由分组共享的依赖包类型：注册器装配时一次性注入，分组内不再触碰全局 */
export interface RouteDeps {
    bindRoute: (route: any) => void;
    sendJson: typeof sendJson;
    readJsonBody: typeof readJsonBody;
    /**
     * 仓库作用域（可选）：右栏用 `cwd` 指定「显示哪个仓库」，
     * 服务端必须确认该路径属于某个已注册工作区，而不是本机任意带 `.git` 的目录。
     * 缺省时（旧调用方 / 单测）保持历史宽松行为，避免一次改动打断 9 个测试文件。
     */
    repoScope?: {
        isWithinKnownWorkspace(target: string, workspaces: readonly {
            id: string;
            title: string;
            path: string;
            sessionIds: string[];
            updatedAt: string;
        }[]): boolean;
        /** 按候选解析面板目标；越界/歧义时抛错（由调用方转成 400） */
        resolvePanelRoot(workspaceCwd: string, relativePath?: string): Promise<{
            root: string;
            repo: string | null;
            relativePath: string;
        }>;
    };
    /**
     * 缓存注册表。
     *
     * 为什么挂在 deps 上而不是再加一个位置参数：deps 已经流到全部 5 个路由分组，
     * 从这里注入不需要改任何 `register*Routes(...)` 签名（改签名会波及 9 个测试文件
     * 的 20 处调用点）。分组只需要 `deps.caches?.clearAll()` 就能参与全量刷新。
     *
     * 可选：简易单测构造 deps 时不传也不会抛错，刷新端点退化为「没有可清缓存」。
     */
    caches?: CacheRegistry;
}
