import { t } from '../i18n.js';
import { matchesKeybinding } from '../keybindings.js';
import { cleanText } from './utils.js';
import {
  createPreviewBlockController,
  isCaretOnFirstLine,
  isCaretOnLastLine
} from './preview-block.js';

export interface MathBlockToolsDeps {
  isComposing: () => boolean;
  saveNowAsync: (opts?: { flushAll?: boolean }) => Promise<boolean | void>;
  scheduleSave: () => void;
  ensureStructure: () => void;
  createTextBlock: (text?: string, renderMath?: boolean) => HTMLDivElement;
  placeCaret: (el: Element | null, atEnd?: boolean) => void;
  focusBlock: (block: Element | null, fromBottom?: boolean) => void;
  clearAtomicSelections: () => void;
  selectMathBlockElement: (block: HTMLDivElement) => void;
  selectEntireNote: () => void;
}

export interface MathBlockTools {
  createMathBlock: (tex?: string) => HTMLDivElement;
}

export function createMathBlockTools({
  isComposing,
  saveNowAsync,
  scheduleSave,
  ensureStructure,
  createTextBlock,
  placeCaret,
  focusBlock,
  clearAtomicSelections,
  selectMathBlockElement,
  selectEntireNote
}: MathBlockToolsDeps): MathBlockTools {
  function createMathBlock(tex = ''): HTMLDivElement {
    const initialTex = cleanText(tex).trim();

    const div = document.createElement('div');
    div.className = 'np-block np-math-block';
    div.dataset.type = 'math';
    div.dataset.tex = initialTex;
    div.contentEditable = 'false';

    const surface = document.createElement('div');
    surface.className = 'np-math-surface';

    const preview = document.createElement('div');
    preview.className = 'np-math-preview';

    const body = document.createElement('div');
    body.className = 'np-math-body';

    const textarea = document.createElement('textarea');
    textarea.className = 'np-math-input';
    textarea.value = initialTex;
    textarea.spellcheck = false;
    textarea.placeholder = t('notepad.mathPlaceholder');

    const syncTextareaRows = (): void => {
      const lineCount = textarea.value.split('\n').length;
      textarea.rows = Math.max(2, Math.min(10, lineCount));
    };

    const renderPreview = (): void => {
      const currentTex = (div.dataset.tex || '').trim();
      preview.innerHTML = '';
      preview.classList.toggle('is-empty-preview', !currentTex);
      if (window.katex) {
        try {
          window.katex.render(
            currentTex || `\\text{${t('notepad.emptyMath')}}`,
            preview,
            { displayMode: true, throwOnError: false }
          );
        } catch {
          preview.textContent = currentTex ? `$$${currentTex}$$` : t('notepad.emptyMath');
        }
      } else {
        preview.textContent = currentTex ? `$$${currentTex}$$` : t('notepad.emptyMath');
      }
    };

    const previewCtrl = createPreviewBlockController({
      block: div,
      previewEl: preview,
      focusSource: (fromBottom) => {
        textarea.focus();
        const pos = fromBottom ? textarea.value.length : 0;
        textarea.setSelectionRange(pos, pos);
      },
      isPreviewEnabled: () => true,
      canCollapse: () => (div.dataset.tex || '').trim().length > 0
    });

    const replaceWithEmptyTextBlock = (focusAfter: boolean): void => {
      if (!div.isConnected) return;
      const replacement = createTextBlock('');
      div.replaceWith(replacement);
      ensureStructure();
      if (focusAfter) {
        placeCaret(replacement, false);
      }
      scheduleSave();
    };

    textarea.addEventListener('focus', () => {
      clearAtomicSelections();
      previewCtrl.setFocused(true);
    });

    textarea.addEventListener('blur', () => {
      if (!div.isConnected) return;
      const trimmed = cleanText(textarea.value).trim();
      div.dataset.tex = trimmed;
      if (textarea.value !== trimmed) {
        textarea.value = trimmed;
        syncTextareaRows();
      }
      if (!trimmed) {
        replaceWithEmptyTextBlock(false);
        return;
      }
      renderPreview();
      previewCtrl.setFocused(false);
      scheduleSave();
    });

    textarea.addEventListener('input', () => {
      div.dataset.tex = cleanText(textarea.value);
      syncTextareaRows();
      renderPreview();
      scheduleSave();
    });

    textarea.addEventListener('keydown', (event) => {
      if (isComposing() || event.isComposing || event.keyCode === 229) return;

      if (matchesKeybinding(event, 'notepadSave')) {
        event.preventDefault();
        event.stopPropagation();
        void saveNowAsync({ flushAll: true });
        return;
      }

      if (matchesKeybinding(event, 'notepadSelectAllDocument')) {
        event.preventDefault();
        event.stopPropagation();
        textarea.blur();
        selectEntireNote();
        return;
      }

      if (matchesKeybinding(event, 'notepadSelectAll')) {
        event.preventDefault();
        event.stopPropagation();
        const len = textarea.value.length;
        if (len > 0 && (textarea.selectionStart > 0 || textarea.selectionEnd < len)) {
          textarea.setSelectionRange(0, len);
        } else {
          textarea.blur();
          selectMathBlockElement(div);
        }
        return;
      }

      // Keep all math-editor keys isolated from outer contentEditable handlers.
      event.stopPropagation();

      const hasCtrlOrMeta = event.ctrlKey || event.metaKey;
      const value = textarea.value;
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const collapsed = start === end;

      if (event.key === 'Escape') {
        event.preventDefault();
        textarea.blur();
        return;
      }

      if (event.key === 'Enter' && hasCtrlOrMeta) {
        event.preventDefault();
        let next = div.nextElementSibling;
        if (!next) {
          next = createTextBlock('');
          div.after(next);
          ensureStructure();
        }
        textarea.blur();
        focusBlock(next, false);
        return;
      }

      if (event.key === 'Backspace' && !hasCtrlOrMeta && !event.altKey && !event.shiftKey && value === '') {
        event.preventDefault();
        replaceWithEmptyTextBlock(true);
        return;
      }

      if (!hasCtrlOrMeta && !event.altKey && !event.shiftKey && collapsed) {
        if (event.key === 'ArrowUp' && isCaretOnFirstLine(value, start)) {
          const prev = div.previousElementSibling;
          if (prev) {
            event.preventDefault();
            textarea.blur();
            focusBlock(prev, true);
            return;
          }
        }
        if (event.key === 'ArrowDown' && isCaretOnLastLine(value, end)) {
          const next = div.nextElementSibling;
          if (next) {
            event.preventDefault();
            textarea.blur();
            focusBlock(next, false);
            return;
          }
        }
      }
    });

    surface.addEventListener('click', (event) => {
      if (event.target !== textarea) {
        previewCtrl.enterEdit(false);
      }
    });

    body.appendChild(textarea);
    surface.append(preview, body);
    div.appendChild(surface);

    syncTextareaRows();
    renderPreview();
    previewCtrl.updateCollapse();
    return div;
  }

  return { createMathBlock };
}
