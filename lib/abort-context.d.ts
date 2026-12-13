/** 在指定的 AbortSignal 作用域内执行同步或异步回调。 */
export declare function runWithAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T;
/** 读取当前异步调用链绑定的 AbortSignal（无则返回 undefined）。 */
export declare function currentAbortSignal(): AbortSignal | undefined;
/** 判断异常是否为取消类错误（含 Node AbortError / ABORT_ERR）。 */
export declare function isAbortError(err: unknown): boolean;
/**
 * 归一化取消异常，确保遵守 DSH 工具注册表取消契约：
 * 直接向上传播 `signal.reason` 或 `name === 'AbortError'` 的 Error，绝不包成普通 Error。
 */
export declare function toAbortError(signal?: AbortSignal, fallbackErr?: unknown): unknown;
/** 若当前或显式信号已中止，立即抛出规范的取消异常。 */
export declare function throwIfAborted(signal?: AbortSignal): void;
/**
 * 工具参数结构化校验错误（对齐 DSH `ToolArgsError` / `INVALID_ARGS` 身份语义）。
 * 在不强依赖外部 `@deepseek-ai/dsh-tools` 包的前提下，保留稳定的 name 与 code 供调用方与诊断识别。
 */
export declare class ToolArgsError extends Error {
    readonly code: 'INVALID_ARGS';
    constructor(message: string);
}
