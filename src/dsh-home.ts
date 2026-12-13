import os from 'node:os';
import path from 'node:path';

/**
 * 解析 DeepSeek Harness 主目录（单一事实源）。
 *
 * 为什么必须全仓统一走这里：DSH 允许通过环境变量 `DSH_HOME` 重定向配置、
 * profile、storages 与插件数据目录。此前只有 audit.ts / upgrade-manager.ts 读
 * `DSH_HOME`，而 workspace.ts / proxy.ts / update-settings.ts / image-utils.ts /
 * tools/run.ts / updater.ts 硬编码了 `~/.dsh`，导致自定义 `DSH_HOME` 下数据分裂。
 */
export function resolveDshHome(): string {
  const override = (process.env.DSH_HOME || '').trim();
  return override ? path.resolve(override) : path.join(os.homedir(), '.dsh');
}

/** 本插件私有本地数据目录：`$DSH_HOME/data/dsh-github-flow`。 */
export function resolvePluginDataDir(): string {
  return path.join(resolveDshHome(), 'data', 'dsh-github-flow');
}
