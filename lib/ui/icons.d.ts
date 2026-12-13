/**
 * 官方高清 SVG 矢量组件与图标徽章
 */
export declare function renderOctocat(size?: number, color?: string): any;
export declare function renderGitIcon(size?: number, color?: string): any;
export declare function renderOctocatBadge(size?: number): any;
declare const toolbarPaths: {
    history: string;
    help: string;
    settings: string;
};
export declare function renderToolbarIcon(name: keyof typeof toolbarPaths): any;
export declare function renderPluginBadge(hFactory: any): any;
export {};
