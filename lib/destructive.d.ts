/**
 * 破坏性操作声明表 + 统一闸门。
 *
 * 为什么要有这张表：同一个「拦截 → 返回影响评估 → 要求 confirm: true」的模式在
 * 16 个 (工具, action) 上各写了一遍。任何一处忘写就是漏洞，而漏洞是**看不见的**
 * （工具照常返回成功，没人知道本该拦一次）。表化之后「没有条目 = 没有闸门」可以
 * 一眼审完，并且能被测试穷举。
 *
 * 拦截点收在一处实现（`wrapWithGate`），由每个工具的工厂函数返回时套上——见文件末尾该函数的注释。`src/tools/` 里不再保留任何一行闸门代码。
 *
 * ⚠️ 与旧实现的一处已知差异：`cache delete` / `issue transfer` / `label delete` 的
 * 旧文案里内插了**运行时解析出的仓库名**（`repoTarget`）。注册期拿不到它（要额外打
 * 一次 `gh repo view`），因此文案改为不内插仓库名。渲染层只消费
 * warning/impact/requiredAction 三个字段，不消费 repo，故输出形态无变化。
 */
/** 闸门状态字面量的唯一来源：工具层与渲染层都引用它，不再各写一遍字符串。 */
export declare const GATE_BLOCKED: 'AWAITING_CONFIRMATION';
export interface GatePayload {
    status: typeof GATE_BLOCKED;
    warning: string;
    impact: string;
    requiredAction: string;
    /** 部分工具额外回显的定位字段（action / name / gist_id / cache_id / key / all） */
    [key: string]: unknown;
}
interface GateSpec {
    /**
     * 命中条件。缺省 = 该 action 恒拦。
     *
     * 为什么需要这个字段：`release upload` 只在 clobber 时危险、`skill publish` 只在
     * 正式发布时危险。条件写进表里，过滤逻辑就不再散落在各工具的分支里。
     * 同时用它表达「原实现里位于闸门之前的必填校验」——否则一个缺参数的调用会先拿到
     * 「请确认」而不是本该拿到的「必须提供 xxx」，那是行为回退。
     */
    when?: (args: any) => boolean;
    describe(args: any): GatePayload;
}
export declare const DESTRUCTIVE_ACTIONS: Record<string, Record<string, GateSpec>>;
/** 记录一次"人已在官方审核弹窗里批准了这个调用"（s2 的 `approval-gate.ts` 调用） */
export declare function markApproved(callId: unknown): void;
/** 清空批准标记。只给测试与卸载用——正常运行由 `guardDestructive` 一次性消费 */
export declare function resetApprovedCalls(): void;
/**
 * 忘掉一个批准标记（`main.ts` 的 `tools/result` 切面调用）。
 *
 * 为什么需要：`guardDestructive` 只在**工具体真的被调用**时才消费标记。若批准之后被下游
 * `pre-execute` 监听器 deny / cancel、或工具名解析失败导致 body 从未执行，标记就会留到
 * 进程退出。callId 由宿主唯一化，残留不构成越权，但那既是无界增长，也与上面
 * "不残留"的承诺不符——所以补一个确定性的回收点。
 */
export declare function forgetApproved(callId: unknown): void;
/**
 * 这个 (工具, 参数) 组合是否命中闸门表的**危险条件**（不看 `confirm`）。
 *
 * 与 `guardDestructive` 的唯一差别就是"不看 `confirm`"：审核判定必须如此，否则模型只要
 * 每次都带上 `confirm: true` 就能永久绕过审核弹窗，审核就退化成装饰。
 */
export declare function isDestructiveCall(toolName: string, args: any): boolean;
/**
 * 统一闸门：命中则返回拦截载荷，否则返回 undefined。
 *
 * `confirm === true` 的判定放在这里而不是每个 describe 里——15 份重复的
 * `if (args.confirm !== true)` 正是这次要消掉的东西。
 *
 * @param exec 宿主 `ToolRunContext`（含 `callId`）。仅用于消费"s2 已批准"标记；
 *   缺省时行为与 s1 完全一致（`phase38-gate` 的逐条断言不受影响）。
 */
export declare function guardDestructive(toolName: string, args: any, exec?: any): GatePayload | undefined;
/**
 * 用闸门、并发分类器、入参守卫与取消信号上下文包一层工具定义（注册期唯一入口）。
 *
 * 为什么包在注册期而不是 `executor.run()`：`run()` 只看得见 argv，看不见
 * `action` / `confirm` 语义。把语义解析塞进 argv 层就是把简单问题复杂化。
 *
 * 保持 `name` / `description` / `parameters` / `output` 原引用不变，
 * 同时补齐 DSH 0.3.0 工具合约：
 * 1. `isConcurrencySafe(args)` 纯同步并发分类器（与 `WRITE_ACTIONS` 同源）；
 * 2. 原始 `ToolDefinition` 入口入参对象守卫（非法入参抛 `ToolArgsError` / `INVALID_ARGS`）；
 * 3. `exec.signal` 前置检查与 `AsyncLocalStorage` 全链路透传（中止传播 `AbortError`）。
 */
export declare function wrapWithGate<T extends {
    name: string;
    parameters?: {
        properties?: Record<string, any>;
        required?: string[];
    };
    isConcurrencySafe?: (args: unknown) => boolean;
    execute: (...a: any[]) => any;
}>(tool: T): T;
export {};
