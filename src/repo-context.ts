import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * 一次工具调用的「已确定仓库目标」。
 *
 * 为什么要有它：`repo` / `local_repo` 只能说明用户想让**哪一次操作**落在哪个仓库，
 * 而审核规则、审批卡标题、操作记录、执行目录都必须基于**同一个**解析结果。
 * 若各处各自再推一遍（甚至先从 `cwd` 猜一次），就会出现「审核说 A 仓库、
 * 实际写到 B 仓库」这种无法自证的一致性故障。
 */
export interface RepoTarget {
  /** 会话工作区目录：文件类参数（body_file 等）的解析基准，永远是用户看到的那个目录 */
  workspaceCwd: string;
  /** 本次操作实际作用的本地工作树根；纯远端操作可以没有 */
  repoRoot?: string;
  /** 工作区内的仓库相对路径（'proj-a' / 'group/proj-b' / '.'） */
  relativePath?: string;
  /** 已确认的 GitHub 远端全名 */
  remoteRepo?: string;
  /** 目标是怎么定下来的，用于结果回显与排障 */
  source: 'worktree' | 'local-repo' | 'explicit-remote' | 'single-candidate';
}

/** 按 callId 保存本次调用的目标，供 `tools/result`（异步上下文之外）与审核取用 */
const callTargets = new Map<string, RepoTarget>();

export function setCallTarget(callId: unknown, target: RepoTarget | undefined): void {
  if (typeof callId !== 'string' || callId === '') return;
  if (target) callTargets.set(callId, target);
  else callTargets.delete(callId);
}

export function getCallTarget(callId: unknown): RepoTarget | undefined {
  if (typeof callId !== 'string' || callId === '') return undefined;
  return callTargets.get(callId);
}

export function clearCallTarget(callId: unknown): void {
  if (typeof callId !== 'string' || callId === '') return;
  callTargets.delete(callId);
}

/** 卸载/测试用：清空全部绑定，避免热重载后残留旧目标 */
export function resetCallTargets(): void {
  callTargets.clear();
}

const targetStorage = new AsyncLocalStorage<RepoTarget>();

/**
 * 在目标作用域内执行工具体。
 *
 * 与 `abort-context` 同款理由：19 个工具内部有上百处间接调用，
 * 逐个传参既容易漏，也会把 `executor` 的签名污染成「什么都得带目标」。
 */
export function runWithRepoTarget<T>(target: RepoTarget | undefined, fn: () => T): T {
  if (!target) return fn();
  return targetStorage.run(target, fn);
}

/** 读取当前调用链绑定的目标（无则 undefined，调用方必须按「未绑定」处理） */
export function currentRepoTarget(): RepoTarget | undefined {
  return targetStorage.getStore();
}

/**
 * 文件类入参的解析基准。
 *
 * 始终是会话工作区：用户在聊天里写 `body_file: 'notes/pr.md'` 指的是他看到的目录，
 * 不是我们内部决定切过去的子仓库。
 */
export function currentWorkspaceCwd(): string | undefined {
  return targetStorage.getStore()?.workspaceCwd;
}

/** 需要本地工作树的动作：只有这些才允许把 git 执行目录切到子仓库 */
export function currentRepoRoot(): string | undefined {
  return targetStorage.getStore()?.repoRoot;
}
