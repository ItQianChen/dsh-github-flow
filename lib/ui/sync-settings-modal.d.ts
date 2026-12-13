/** GitHub 工作台「设置」弹窗：左侧分区导航，右侧显示对应的配置表单。
 */
export declare function GlobalSyncSettingsModal(props: {
    isOpen: boolean;
    onClose: () => void;
    currentSettings: any;
    onSave: (newSettings: any) => void;
    onClearCache: () => void;
    initialSection?: string;
}): any;
