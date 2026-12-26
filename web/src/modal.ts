import { ContextMenuManager, ModalStack } from '../vendor/modal/index.js';
import type {
  ContextMenuActionItem,
  ContextMenuCheckboxGroupItem,
  ContextMenuCheckboxOption,
  ContextMenuItem,
  ContextMenuRadioItem,
  ContextMenuShowOptions,
  ContextMenuSubmenuItem,
  ContextMenuToggleItem,
  ModalCloseReason,
  ModalEntry
} from '../vendor/modal/index.js';

export type {
  ContextMenuActionItem,
  ContextMenuCheckboxGroupItem,
  ContextMenuCheckboxOption,
  ContextMenuItem,
  ContextMenuRadioItem,
  ContextMenuShowOptions,
  ContextMenuSubmenuItem,
  ContextMenuToggleItem,
  ModalCloseReason,
  ModalEntry
};

export const modalStack = new ModalStack({
  baseZIndex: 100,
  zIndexStep: 10
});

export const contextMenu = new ContextMenuManager({
  zIndex: 300,
  menuClassName: 'image-menu'
});

export function pushModal(entry: ModalEntry): void {
  modalStack.push(entry);
}

export function popModal(id?: string, reason?: ModalCloseReason): boolean {
  return modalStack.pop(id, reason);
}

export function isModalOpen(id: string): boolean {
  return modalStack.isOpen(id);
}

export function hasOpenModal(): boolean {
  return modalStack.hasOpen();
}

export function bindModalStack(): () => void {
  return modalStack.bind();
}

export function showContextMenu(
  x: number,
  y: number,
  items: readonly ContextMenuItem[],
  options?: ContextMenuShowOptions
): void {
  contextMenu.show(x, y, items, options);
}

export function hideContextMenu(): void {
  contextMenu.hide();
}

export function isContextMenuOpen(): boolean {
  return contextMenu.isOpen();
}

export function bindContextMenu(onBeforeShow?: () => void): () => void {
  contextMenu.setOnBeforeShow(onBeforeShow ?? null);
  return contextMenu.bind();
}
