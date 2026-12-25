export type ModalCloseReason = 'escape' | 'backdrop' | 'programmatic' | 'parent';
export interface ModalEntry {
    id: string;
    element: HTMLElement;
    parentId?: string;
    closeOnEscape?: boolean;
    closeOnBackdrop?: boolean;
    beforeClose?: (reason: ModalCloseReason) => boolean | void;
    onClose?: (reason: ModalCloseReason) => void;
    onKeyDown?: (event: KeyboardEvent) => boolean | void;
}
export interface ModalStackOptions {
    baseZIndex?: number;
    zIndexStep?: number;
    doc?: Document;
}
export interface ContextMenuActionItem {
    type?: 'item';
    label: string;
    danger?: boolean;
    disabled?: boolean;
    checked?: boolean;
    role?: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio';
    closeOnSelect?: boolean;
    onSelect: () => void | Promise<void>;
}
export interface ContextMenuSeparatorItem {
    type: 'separator';
}
export interface ContextMenuSubmenuItem {
    type: 'submenu';
    label: string;
    items: readonly ContextMenuItem[];
}
export type ContextMenuItem = ContextMenuActionItem | ContextMenuSeparatorItem | ContextMenuSubmenuItem;
export interface ContextMenuShowOptions {
    className?: string;
}
export interface ContextMenuOptions {
    zIndex?: number;
    menuClassName?: string;
    doc?: Document;
    win?: Window;
    onBeforeShow?: () => void;
}
