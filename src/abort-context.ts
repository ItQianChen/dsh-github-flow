import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 每次工具/命令调用的取消信号上下文（基于 AsyncLocalStorage）。
 *
 * 为什么使用 AsyncLocalStorage 配合显式 options.signal：
 * 19 个工具与多处执行器编排（如 task-primitives、getPrDetail、view_images）包含上百处
 * 间接的 `executor.run()` / `getRepoMetadata()` / `getGhVersion()` 调用。
 * 在工具入口 `wrapWithGate` 与 `/gh` 命令入口用 `runWithAbortSignal(exec?.signal, ...)`
 * 包裹后，整条异步调用链下的所有子进程都会自动继承该次调用的 `AbortSignal`，
 * 既不遗漏任何内部子进程，也完全隔离并发调用；显式传入 `options.signal` 时以显式优先。
 */
const abortSignalStorage = new AsyncLocalStorage<AbortSignal>();

/** 在指定的 AbortSignal 作用域内执行同步或异步回调。 */
export function runWithAbortSignal<T>(signal: AbortSignal | undefined, fn: () => T): T {
  if (signal && typeof signal.aborted === 'boolean') {
    return abortSignalStorage.run(signal, fn);
  }
  return fn();
}

/** 读取当前异步调用链绑定的 AbortSignal（无则返回 undefined）。 */
export function currentAbortSignal(): AbortSignal | undefined {
  return abortSignalStorage.getStore();
}

/** 判断异常是否为取消类错误（含 Node AbortError / ABORT_ERR）。 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: unknown; code?: unknown };
  return e.name === 'AbortError' || e.code === 'ABORT_ERR';
}

/**
 * 归一化取消异常，确保遵守 DSH 工具注册表取消契约：
 * 直接向上传播 `signal.reason` 或 `name === 'AbortError'` 的 Error，绝不包成普通 Error。
 */
export function toAbortError(signal?: AbortSignal, fallbackErr?: unknown): unknown {
  if (signal && signal.aborted && signal.reason !== undefined) {
    if (signal.reason instanceof Error) {
      return signal.reason;
    }
    if (typeof signal.reason === 'string') {
      return Object.assign(new Error(signal.reason || 'Operation aborted'), { name: 'AbortError' });
    }
    return signal.reason;
  }
  if (fallbackErr instanceof Error && isAbortError(fallbackErr)) {
    fallbackErr.name = 'AbortError';
    return fallbackErr;
  }
  return Object.assign(new Error('Operation aborted'), { name: 'AbortError' });
}

/** 若当前或显式信号已中止，立即抛出规范的取消异常。 */
export function throwIfAborted(signal?: AbortSignal): void {
  const effective = signal ?? currentAbortSignal();
  if (effective?.aborted) {
    throw toAbortError(effective);
  }
}

/**
 * 工具参数结构化校验错误（对齐 DSH `ToolArgsError` / `INVALID_ARGS` 身份语义）。
 * 在不强依赖外部 `@deepseek-ai/dsh-tools` 包的前提下，保留稳定的 name 与 code 供调用方与诊断识别。
 */
export class ToolArgsError extends Error {
  readonly code = 'INVALID_ARGS' as const;

  constructor(message: string) {
    super(message);
    this.name = 'ToolArgsError';
  }
}
