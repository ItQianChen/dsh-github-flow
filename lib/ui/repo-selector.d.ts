import type { ShowToast } from './toast.js';
import { type PanelRepoTarget } from './utils.js';
export interface RepoSelectorProps extends PanelRepoTarget {
    associatedRepos?: any[];
    currentRepo?: string;
    onRepoSwitched?: (repo: string) => void;
    showToast?: ShowToast;
}
/** 顶部快捷链接与下拉选择器的写入共用目标解析，不把父目录误作当前仓库。 */
export declare function setPanelDefaultRepo({ cwd, relativePath }: PanelRepoTarget, repo: string, remote?: string): Promise<void>;
/**
 * 关联仓库（上游源仓库 ↔ 个人复刻 Fork）切换下拉组件。
 *
 * 为什么单仓库时返回 null：单仓库场景没有切换意义，保持现有卡片外观 100% 纯净零噪音；
 * 仅在检测到当前工作区存在双 remote 或 Fork 关联拓扑时激活。
 */
export declare function RepoSelectorDropdown(props: RepoSelectorProps): any;
