import { ModalStack } from '../vendor/modal/index.js';
import type { ModalCloseReason, ModalEntry } from '../vendor/modal/index.js';

export type { ModalCloseReason, ModalEntry };

export const modalStack = new ModalStack({
  baseZIndex: 100,
  zIndexStep: 10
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
