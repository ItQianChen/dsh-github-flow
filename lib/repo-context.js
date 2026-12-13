import { AsyncLocalStorage } from 'node:async_hooks';
/** 按 callId 保存本次调用的目标，供 `tools/result`（异步上下文之外）与审核取用 */
const callTargets = new Map();
export function setCallTarget(callId, target) {
    if (typeof callId !== 'string' || callId === '')
        return;
    if (target)
        callTargets.set(callId, target);
    else
        callTargets.delete(callId);
}
export function getCallTarget(callId) {
    if (typeof callId !== 'string' || callId === '')
        return undefined;
    return callTargets.get(callId);
}
export function clearCallTarget(callId) {
    if (typeof callId !== 'string' || callId === '')
        return;
    callTargets.delete(callId);
}
/** 卸载/测试用：清空全部绑定，避免热重载后残留旧目标 */
export function resetCallTargets() {
    callTargets.clear();
}
const targetStorage = new AsyncLocalStorage();
/**
 * 在目标作用域内执行工具体。
 *
 * 与 `abort-context` 同款理由：19 个工具内部有上百处间接调用，
 * 逐个传参既容易漏，也会把 `executor` 的签名污染成「什么都得带目标」。
 */
export function runWithRepoTarget(target, fn) {
    if (!target)
        return fn();
    return targetStorage.run(target, fn);
}
/** 读取当前调用链绑定的目标（无则 undefined，调用方必须按「未绑定」处理） */
export function currentRepoTarget() {
    return targetStorage.getStore();
}
/**
 * 文件类入参的解析基准。
 *
 * 始终是会话工作区：用户在聊天里写 `body_file: 'notes/pr.md'` 指的是他看到的目录，
 * 不是我们内部决定切过去的子仓库。
 */
export function currentWorkspaceCwd() {
    return targetStorage.getStore()?.workspaceCwd;
}
/** 需要本地工作树的动作：只有这些才允许把 git 执行目录切到子仓库 */
export function currentRepoRoot() {
    return targetStorage.getStore()?.repoRoot;
}
