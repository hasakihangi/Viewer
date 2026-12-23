import type { ModalCloseReason, ModalEntry, ModalStackOptions } from './types.js';
export declare class ModalStack {
    private stack;
    private readonly baseZIndex;
    private readonly zIndexStep;
    private readonly doc;
    private unbindFn;
    constructor(options?: ModalStackOptions);
    push(entry: ModalEntry): void;
    pop(id?: string, reason?: ModalCloseReason): boolean;
    popAll(reason?: ModalCloseReason): void;
    isOpen(id: string): boolean;
    hasOpen(): boolean;
    top(): ModalEntry | undefined;
    size(): number;
    bind(): () => void;
    private syncZIndex;
}
