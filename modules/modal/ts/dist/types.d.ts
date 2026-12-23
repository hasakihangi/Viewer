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
