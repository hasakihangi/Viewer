import type { ContextMenuItem, ContextMenuOptions, ContextMenuShowOptions } from './types.js';
export declare class ContextMenuManager {
    private readonly zIndex;
    private readonly menuClassName;
    private readonly doc;
    private readonly win;
    private onBeforeShowCb;
    private menuEl;
    private unbindFn;
    private swallowTimer;
    private swallowClickHandler;
    constructor(options?: ContextMenuOptions);
    setOnBeforeShow(cb: (() => void) | null): void;
    isOpen(): boolean;
    hide(): void;
    show(x: number, y: number, items: readonly ContextMenuItem[], options?: ContextMenuShowOptions): void;
    bind(): () => void;
    private ensureElement;
    private renderItems;
    private buildRadioOrToggleButton;
    private buildCheckboxGroup;
    private buildActionButton;
    private buildSubmenu;
    private armClickSwallow;
    private clearClickSwallow;
}
