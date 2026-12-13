import fs from 'node:fs';
import path from 'node:path';

/**
 * 取待监听的真实 git 元数据目录。
 *
 * 只做「解析位置」，不做任何 Git 子进程：worktree 的 `.git` 是文本指针文件，
 * 读一行即可；解析不出来时退回 `<cwd>/.git`，让调用方原有的兜底分支继续生效。
 */
function resolveGitDirForWatch(cwd: string): string {
  const dotGit = path.join(cwd, '.git');
  try {
    const st = fs.statSync(dotGit);
    if (st.isDirectory()) return dotGit;
    if (!st.isFile()) return dotGit;
    const pointer = fs.readFileSync(dotGit, 'utf8');
    const m = /^\s*gitdir:\s*(.+?)\s*$/m.exec(pointer);
    if (!m) return dotGit;
    const raw = m[1].replace(/[\\/]+$/, '');
    const resolved = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(cwd, raw);
    return fs.existsSync(resolved) ? resolved : dotGit;
  } catch {
    return dotGit;
  }
}

/**
 * Git 元数据变更事件载荷
 */
export interface GitChangeEvent {
  /** 是否检测到本地 Git 元数据变动 */
  changed?: boolean;
  /** 触发时间戳（毫秒） */
  at?: number;
  /** 是否因达到长轮询上限而超时返回 */
  timeout?: boolean;
}

/**
 * Git 监听器配置项
 */
export interface GitWatchOptions {
  /** 防抖时间（毫秒），默认 800ms */
  debounceMs?: number;
  /** 长轮询超时时间（毫秒），默认 35,000ms */
  timeoutMs?: number;
}

/**
 * 定向针对 .git/HEAD 与 .git/index 创建非递归文件系统监听器。
 * 零源码目录遍历，避免句柄耗尽与高 CPU 占用。
 *
 * 核心机制：
 * 1. 靶向监听：仅监控 .git/HEAD 与 .git/index，若都不存在则兜底监控 .git 目录；
 * 2. 800ms 防抖合并：避免连续 git 操作（如 git add 多个文件）产生事件风暴；
 * 3. 单次触发保证（At-Most-Once）：变更触发或超时熔断后，立即自动执行清理并释放全部句柄；
 * 4. 显式释放：返回可随时主动调用的清理函数 stop()。
 *
 * @param cwd 目标 Git 仓库根目录
 * @param onTrigger 变更发生或超时触发时的回调函数
 * @param options 可选配置项（防抖与超时时间）
 * @returns 停止监听并释放全部句柄的清理函数
 */
export function watchGitMetadata(
  cwd: string,
  onTrigger: (event: GitChangeEvent) => void,
  options?: GitWatchOptions
): () => void {
  const debounceMs = options?.debounceMs ?? 800;
  const timeoutMs = options?.timeoutMs ?? 35_000;

  /*
   * 解析真正的 git 元数据目录。
   *
   * 为什么不能直接拼 `<cwd>/.git`：`git worktree` 出来的工作树里 `.git` 是**文件**，
   * 内容是 `gitdir: <主仓>/.git/worktrees/<name>`。直接拼目录会让 HEAD / index
   * 全部不存在 → 监听建不起来 → 「本地一改就自动刷新」在多分支并行开发时静默失效。
   *
   * worktree 的 HEAD 与 index 都在**局部**目录（`worktrees/<name>/`）里，共享目录
   * 放的是 config/refs，所以只监听局部目录即可。
   */
  const gitDir = resolveGitDirForWatch(cwd);
  let stopped = false;
  let debounceTimer: NodeJS.Timeout | null = null;
  let timeoutTimer: NodeJS.Timeout | null = null;
  const watchers: fs.FSWatcher[] = [];

  const cleanup = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    for (const w of watchers) {
      try {
        w.close();
      } catch {}
    }
    watchers.length = 0;
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    cleanup();
  };

  const triggerChange = () => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      if (stopped) return;
      stopped = true;
      cleanup();
      try {
        onTrigger({ changed: true, at: Date.now() });
      } catch {}
    }, debounceMs);
  };

  try {
    const targets = [path.join(gitDir, 'HEAD'), path.join(gitDir, 'index')];
    for (const target of targets) {
      if (fs.existsSync(target)) {
        watchers.push(fs.watch(target, triggerChange));
      }
    }
    if (watchers.length === 0 && fs.existsSync(gitDir)) {
      watchers.push(fs.watch(gitDir, triggerChange));
    }

    timeoutTimer = setTimeout(() => {
      if (stopped) return;
      stopped = true;
      cleanup();
      try {
        onTrigger({ timeout: true });
      } catch {}
    }, timeoutMs);
  } catch (err) {
    cleanup();
    throw err;
  }

  return stop;
}
