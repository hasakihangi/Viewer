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
    type?: 'action' | 'item';
    id?: string;
    label: string;
    danger?: boolean;
    disabled?: boolean;
    checked?: boolean;
    role?: 'menuitem' | 'menuitemcheckbox' | 'menuitemradio';
    closeOnSelect?: boolean;
    onSelect: () => void | Promise<void>;
}
export interface ContextMenuToggleItem {
    type: 'toggle';
    id?: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    closeOnSelect?: boolean;
    onSelect: () => void | Promise<void>;
}
export interface ContextMenuRadioItem {
    type: 'radio';
    id?: string;
    label: string;
    checked: boolean;
    disabled?: boolean;
    closeOnSelect?: boolean;
    onSelect: () => void | Promise<void>;
}
export interface ContextMenuCheckboxOption {
    id?: string;
    label: string;
    state: 'all' | 'some' | 'none';
    disabled?: boolean;
    closeOnSelect?: boolean;
    onSelect: () => void | Promise<void>;
}
export interface ContextMenuCheckboxGroupItem {
    type: 'checkbox-group';
    id?: string;
    label?: string;
    scrollable?: boolean;
    items: readonly ContextMenuCheckboxOption[];
}
export interface ContextMenuSeparatorItem {
    type: 'separator';
}
export interface ContextMenuSubmenuItem {
    type: 'submenu';
    id?: string;
    label: string;
    items: readonly ContextMenuItem[];
}
export type ContextMenuItem = ContextMenuActionItem | ContextMenuToggleItem | ContextMenuRadioItem | ContextMenuCheckboxGroupItem | ContextMenuSeparatorItem | ContextMenuSubmenuItem;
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
