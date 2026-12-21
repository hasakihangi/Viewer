import { t } from '../i18n.js';
import { matchesKeybinding } from '../keybindings.js';
import { CODE_INDENT, CODE_PAIRS, CODE_BRACKET_CLOSERS, cleanText } from './utils.js';

export function setCodeBlockTabLevel(block, level) {
  const tabs = Math.max(0, Math.min(16, Number(level) || 0));
  if (tabs > 0) {
    block.dataset.tabLevel = String(tabs);
    block.style.setProperty('--tab-level', String(tabs));
  } else {
    delete block.dataset.tabLevel;
    block.style.removeProperty('--tab-level');
  }
}

export function replaceCodeRange(ta, start, end, text, selStart, selEnd = selStart) {
  ta.focus();
  ta.setSelectionRange(start, end);
  let inserted = false;
  try {
    inserted = document.execCommand('insertText', false, text);
  } catch {
    inserted = false;
  }
  if (!inserted) {
    ta.setRangeText(text, start, end, 'end');
  }
  ta.setSelectionRange(selStart, selEnd);
  ta.dispatchEvent(new Event('input', { bubbles: false }));
}

export function isInsideCodeString(text) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    }
  }
  return !!quote;
}

const CODE_HIGHLIGHT_LANGS = new Set([
  'code', 'c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'hh',
  'csharp', 'c#', 'cs',
  'js', 'jsx', 'mjs', 'cjs', 'javascript',
  'ts', 'tsx', 'mts', 'cts', 'typescript',
  'java', 'go', 'golang', 'rust', 'rs', 'swift', 'kotlin', 'kt',
  'php', 'dart', 'glsl', 'hlsl', 'wgsl', 'json', 'jsonc',
  'python', 'py'
]);

const CODE_CTRL_KEYWORDS = new Set([
  'if', 'else', 'switch', 'case', 'for', 'foreach', 'while', 'do',
  'break', 'continue', 'return', 'goto', 'try', 'catch', 'finally',
  'throw', 'yield', 'import', 'export', 'from', 'as', 'match', 'defer',
  'package', 'await', 'async', 'with', 'raise', 'elif', 'pass', 'except', 'when'
]);

const CODE_DECL_KEYWORDS = new Set([
  'public', 'private', 'protected', 'internal', 'readonly', 'record',
  'struct', 'class', 'interface', 'enum', 'namespace', 'using', 'void',
  'const', 'let', 'var', 'function', 'new', 'this', 'base', 'super',
  'static', 'override', 'virtual', 'sealed', 'abstract', 'extern',
  'partial', 'volatile', 'unsafe', 'fixed', 'stackalloc', 'checked', 'unchecked',
  'ref', 'out', 'in', 'params', 'is', 'not', 'and', 'or', 'of', 'typeof',
  'sizeof', 'nameof', 'default', 'delegate', 'event', 'get', 'set', 'init',
  'where', 'select', 'true', 'false', 'null', 'nullptr', 'undefined', 'NaN', 'Infinity',
  'bool', 'boolean', 'byte', 'sbyte', 'short', 'ushort', 'int', 'uint',
  'long', 'ulong', 'nint', 'nuint', 'float', 'double', 'decimal', 'char',
  'string', 'object', 'dynamic', 'number', 'symbol', 'bigint', 'any', 'unknown', 'never',
  'auto', 'signed', 'unsigned', 'size_t', 'int8_t', 'uint8_t', 'int16_t', 'uint16_t',
  'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'typedef', 'typename', 'template',
  'operator', 'inline', 'constexpr', 'consteval', 'noexcept', 'explicit', 'friend',
  'mutable', 'nullptr_t', 'decltype', 'final', 'extends', 'implements', 'instanceof',
  'delete', 'debugger', 'enum', 'type', 'declare', 'module', 'keyof', 'infer',
  'fn', 'pub', 'impl', 'trait', 'mut', 'self', 'Self', 'crate', 'mod', 'use', 'move',
  'func', 'chan', 'map', 'range', 'go', 'def', 'lambda', 'None', 'True', 'False'
]);

export function isCodeHighlightLang(lang) {
  const key = (lang || '').trim().toLowerCase();
  return key !== '' && CODE_HIGHLIGHT_LANGS.has(key);
}

export function escapeCodeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function highlightCodeHtml(code, lang) {
  const src = code || '';
  const isPy = /^(python|py)$/i.test((lang || '').trim());
  let out = '';
  let i = 0;
  const len = src.length;

  const span = (cls, text) => `<span class="tok-${cls}">${escapeCodeHtml(text)}</span>`;

  while (i < len) {
    const ch = src[i];
    const next = i + 1 < len ? src[i + 1] : '';

    // Line comment //
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      out += span('cmt', src.slice(start, i));
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
      out += span('cmt', src.slice(start, i));
      continue;
    }

    // Hash: Python comment or C/C#/C++ preprocessor directive
    if (ch === '#') {
      const start = i;
      if (isPy) {
        while (i < len && src[i] !== '\n') i += 1;
        out += span('cmt', src.slice(start, i));
      } else {
        i += 1;
        while (i < len && (src[i] === ' ' || src[i] === '\t')) i += 1;
        while (i < len && /[A-Za-z0-9_]/.test(src[i])) i += 1;
        out += span('pre', src.slice(start, i));
      }
      continue;
    }

    // Verbatim / interpolated C# string prefix: @", $", $@", @$"
    if ((ch === '@' || ch === '$') && (next === '"' || ((next === '$' || next === '@') && src[i + 2] === '"'))) {
      const start = i;
      const verbatim = ch === '@' || next === '@';
      i += (next === '"' ? 2 : 3);
      while (i < len) {
        if (verbatim) {
          if (src[i] === '"') {
            if (src[i + 1] === '"') { i += 2; continue; }
            i += 1;
            break;
          }
        } else {
          if (src[i] === '\\' && i + 1 < len) { i += 2; continue; }
          if (src[i] === '"') { i += 1; break; }
          if (src[i] === '\n') break;
        }
        i += 1;
      }
      out += span('str', src.slice(start, i));
      continue;
    }

    // Strings: "...", '...', `...`
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (src[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        if (quote !== '`' && src[i] === '\n') break;
        i += 1;
      }
      out += span('str', src.slice(start, i));
      continue;
    }

    // Numbers: hex, binary, decimal, float, suffixes
    if ((ch >= '0' && ch <= '9') || (ch === '.' && next >= '0' && next <= '9')) {
      const start = i;
      if (ch === '0' && (next === 'x' || next === 'X')) {
        i += 2;
        while (i < len && /[0-9a-fA-F_]/.test(src[i])) i += 1;
      } else if (ch === '0' && (next === 'b' || next === 'B')) {
        i += 2;
        while (i < len && /[01_]/.test(src[i])) i += 1;
      } else {
        while (i < len && /[0-9_]/.test(src[i])) i += 1;
        if (i < len && src[i] === '.' && /[0-9]/.test(src[i + 1] || '')) {
          i += 1;
          while (i < len && /[0-9_]/.test(src[i])) i += 1;
        }
        if (i < len && (src[i] === 'e' || src[i] === 'E')) {
          const expStart = i;
          i += 1;
          if (i < len && (src[i] === '+' || src[i] === '-')) i += 1;
          if (i < len && /[0-9]/.test(src[i])) {
            while (i < len && /[0-9_]/.test(src[i])) i += 1;
          } else {
            i = expStart;
          }
        }
      }
      while (i < len && /[uUlLfFdDmMn]/.test(src[i])) i += 1;
      out += span('num', src.slice(start, i));
      continue;
    }

    // Identifiers / Keywords / Types / Functions
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      const word = src.slice(start, i);
      if (CODE_CTRL_KEYWORDS.has(word)) {
        out += span('ctrl', word);
      } else if (CODE_DECL_KEYWORDS.has(word)) {
        out += span('kw', word);
      } else {
        // Peek ahead (skipping spaces) for '(' -> function call/declaration
        let peek = i;
        while (peek < len && (src[peek] === ' ' || src[peek] === '\t')) peek += 1;
        if (src[peek] === '(') {
          out += span('fn', word);
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
          out += span('type', word);
        } else {
          out += escapeCodeHtml(word);
        }
      }
      continue;
    }

    // Plain character (operators, punctuation, whitespace)
    out += escapeCodeHtml(ch);
    i += 1;
  }

  if (src === '' || src.endsWith('\n')) out += ' ';
  return out;
}

export function createCodeBlockTools({
  isComposing,
  saveNowAsync,
  scheduleSave,
  ensureStructure,
  createTextBlock,
  placeCaret,
  focusBlock,
  clearImageSelection,
  clearCloseSelection,
  updateIndentGuides
}) {
  function handleCodeKeydown(event, block, ta) {
    if (isComposing() || event.isComposing || event.keyCode === 229) return;

    if (matchesKeybinding(event, 'notepadSave')) {
      event.preventDefault();
      event.stopPropagation();
      saveNowAsync({ flushAll: true });
      return;
    }

    // Keep all code-editor keys isolated from outer contentEditable handlers.
    event.stopPropagation();

    const value = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const collapsed = start === end;
    const hasCtrlOrMeta = event.ctrlKey || event.metaKey;

    // Ctrl+] / Ctrl+[ adjusts the code block's outer Tab-block indentation.
    if (hasCtrlOrMeta && !event.altKey && !event.shiftKey && (event.key === ']' || event.key === '[')) {
      event.preventDefault();
      const cur = Number(block.dataset.tabLevel) || 0;
      const next = event.key === ']' ? cur + 1 : Math.max(0, cur - 1);
      if (next !== cur) {
        setCodeBlockTabLevel(block, next);
        scheduleSave();
      }
      return;
    }

    // Escape exits the code block to the next block in the note.
    if (event.key === 'Escape' && !hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      let next = block.nextElementSibling;
      if (!next) {
        const tabs = Number(block.dataset.tabLevel) || 0;
        next = createTextBlock('\t'.repeat(tabs));
        block.after(next);
        ensureStructure();
      }
      ta.blur();
      focusBlock(next, false);
      return;
    }

    // Alt+ArrowUp / Alt+ArrowDown: move lines; Shift+Alt+ArrowUp/Down: duplicate lines.
    if (event.altKey && !hasCtrlOrMeta && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const endSearchFrom = end > start && value[end - 1] === '\n' ? end - 1 : end;
      let lineEnd = value.indexOf('\n', endSearchFrom);
      if (lineEnd === -1) lineEnd = value.length;
      const selectedLines = value.slice(lineStart, lineEnd);

      if (event.shiftKey) {
        if (event.key === 'ArrowUp') {
          replaceCodeRange(ta, lineStart, lineStart, selectedLines + '\n', start, end);
        } else {
          const offset = selectedLines.length + 1;
          replaceCodeRange(ta, lineEnd, lineEnd, '\n' + selectedLines, start + offset, end + offset);
        }
        return;
      }

      if (event.key === 'ArrowUp') {
        if (lineStart === 0) return;
        const prevLineStart = value.lastIndexOf('\n', lineStart - 2) + 1;
        const prevLine = value.slice(prevLineStart, lineStart - 1);
        const delta = prevLine.length + 1;
        replaceCodeRange(ta, prevLineStart, lineEnd, selectedLines + '\n' + prevLine, start - delta, end - delta);
      } else {
        if (lineEnd >= value.length) return;
        let nextLineEnd = value.indexOf('\n', lineEnd + 1);
        if (nextLineEnd === -1) nextLineEnd = value.length;
        const nextLine = value.slice(lineEnd + 1, nextLineEnd);
        const delta = nextLine.length + 1;
        replaceCodeRange(ta, lineStart, nextLineEnd, nextLine + '\n' + selectedLines, start + delta, end + delta);
      }
      return;
    }

    // Ctrl+Enter / Ctrl+Shift+Enter: insert line below / above without splitting current line.
    if (event.key === 'Enter' && hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', end);
      if (lineEnd === -1) lineEnd = value.length;
      const currentLine = value.slice(lineStart, lineEnd);
      const indent = (currentLine.match(/^[ \t]*/) || [''])[0];
      if (event.shiftKey) {
        replaceCodeRange(ta, lineStart, lineStart, indent + '\n', lineStart + indent.length);
      } else {
        replaceCodeRange(ta, lineEnd, lineEnd, '\n' + indent, lineEnd + 1 + indent.length);
      }
      return;
    }

    // ArrowUp on first line / ArrowDown on last line exits to adjacent note block.
    if (!hasCtrlOrMeta && !event.altKey && !event.shiftKey && collapsed) {
      if (event.key === 'ArrowUp' && value.lastIndexOf('\n', start - 1) === -1) {
        const prev = block.previousElementSibling;
        if (prev) {
          event.preventDefault();
          ta.blur();
          focusBlock(prev, true);
          return;
        }
      }
      if (event.key === 'ArrowDown' && value.indexOf('\n', end) === -1) {
        const next = block.nextElementSibling;
        if (next) {
          event.preventDefault();
          ta.blur();
          focusBlock(next, false);
          return;
        }
      }
    }

    // Smart Home: toggle between first non-whitespace char and column 0.
    if (event.key === 'Home' && !hasCtrlOrMeta && !event.altKey) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', lineStart);
      if (lineEnd === -1) lineEnd = value.length;
      const line = value.slice(lineStart, lineEnd);
      const indentLen = (line.match(/^[ \t]*/) || [''])[0].length;
      if (indentLen > 0) {
        event.preventDefault();
        const activePos = ta.selectionDirection === 'backward' ? start : end;
        const firstNonWs = lineStart + indentLen;
        const targetPos = activePos === firstNonWs ? lineStart : firstNonWs;
        if (event.shiftKey) {
          const anchor = ta.selectionDirection === 'backward' ? end : start;
          if (targetPos <= anchor) ta.setSelectionRange(targetPos, anchor, 'backward');
          else ta.setSelectionRange(anchor, targetPos, 'forward');
        } else {
          ta.setSelectionRange(targetPos, targetPos);
        }
        return;
      }
    }

    // Tab / Shift+Tab inside code block: indent/outdent with 4 spaces (VSCode default).
    if (event.key === 'Tab' && !hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      const multiLine = !collapsed && value.slice(start, end).includes('\n');
      if (event.shiftKey || multiLine) {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const endSearchFrom = end > start && value[end - 1] === '\n' ? end - 1 : end;
        let lineEnd = value.indexOf('\n', endSearchFrom);
        if (lineEnd === -1) lineEnd = value.length;
        const slice = value.slice(lineStart, lineEnd);
        const lines = slice.split('\n');
        let firstDelta = 0;
        let totalDelta = 0;

        const updated = lines.map((line, idx) => {
          if (event.shiftKey) {
            let remove = 0;
            if (line.startsWith('\t')) remove = 1;
            else {
              const m = line.match(/^ {1,4}/);
              if (m) remove = m[0].length;
            }
            if (idx === 0) firstDelta = -remove;
            totalDelta -= remove;
            return line.slice(remove);
          }
          if (idx === 0) firstDelta = CODE_INDENT.length;
          totalDelta += CODE_INDENT.length;
          return CODE_INDENT + line;
        });

        const nextSelStart = Math.max(lineStart, start + firstDelta);
        const nextSelEnd = Math.max(nextSelStart, end + totalDelta);
        replaceCodeRange(ta, lineStart, lineEnd, updated.join('\n'), nextSelStart, nextSelEnd);
      } else {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        let col = 0;
        for (let i = lineStart; i < start; i++) {
          if (value[i] === '\t') col += 4 - (col % 4);
          else col += 1;
        }
        const spacesCount = 4 - (col % 4);
        const spaces = ' '.repeat(spacesCount);
        replaceCodeRange(ta, start, end, spaces, start + spacesCount);
      }
      return;
    }

    // Smart Enter: auto-indent + brace/bracket expansion.
    if (event.key === 'Enter' && !hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const beforeOnLine = value.slice(lineStart, start);
      const indent = (beforeOnLine.match(/^[ \t]*/) || [''])[0];
      const prevChar = start > 0 ? value[start - 1] : '';
      const nextChar = end < value.length ? value[end] : '';

      if (collapsed && ((prevChar === '{' && nextChar === '}') || (prevChar === '(' && nextChar === ')') || (prevChar === '[' && nextChar === ']'))) {
        const insert = '\n' + indent + CODE_INDENT + '\n' + indent;
        const caret = start + 1 + indent.length + CODE_INDENT.length;
        replaceCodeRange(ta, start, end, insert, caret);
        return;
      }

      const trimmedBefore = beforeOnLine.trimEnd();
      const extraIndent = /[{([:]$/.test(trimmedBefore) ? CODE_INDENT : '';
      const insert = '\n' + indent + extraIndent;
      replaceCodeRange(ta, start, end, insert, start + insert.length);
      return;
    }

    // Smart Backspace: empty code block removal, empty pair deletion, soft-tab outdent.
    if (event.key === 'Backspace' && !hasCtrlOrMeta && !event.altKey && !event.shiftKey) {
      if (value === '' && collapsed) {
        event.preventDefault();
        const tabs = Number(block.dataset.tabLevel) || 0;
        const replacement = createTextBlock('\t'.repeat(tabs));
        block.replaceWith(replacement);
        ensureStructure();
        placeCaret(replacement, true);
        scheduleSave();
        return;
      }
      if (collapsed && start > 0) {
        const prevChar = value[start - 1];
        const nextChar = start < value.length ? value[start] : '';
        if (CODE_PAIRS[prevChar] && CODE_PAIRS[prevChar] === nextChar) {
          event.preventDefault();
          replaceCodeRange(ta, start - 1, start + 1, '', start - 1);
          return;
        }
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const beforeOnLine = value.slice(lineStart, start);
        if (beforeOnLine.length >= 2 && /^ +$/.test(beforeOnLine)) {
          event.preventDefault();
          const remove = beforeOnLine.length % 4 || 4;
          replaceCodeRange(ta, start - remove, start, '', start - remove);
          return;
        }
      }
      return;
    }

    // Smart semicolon (Rider-style): jump past trailing closing brackets to line end.
    if (event.key === ';' && !hasCtrlOrMeta && !event.altKey && collapsed) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', start);
      if (lineEnd === -1) lineEnd = value.length;
      const beforeOnLine = value.slice(lineStart, start);
      const afterOnLine = value.slice(start, lineEnd);
      if (
        /[)\]}]/.test(afterOnLine) &&
        /^[)\]}\s]+;?$/.test(afterOnLine) &&
        !/^\s*for\s*\(/.test(beforeOnLine) &&
        !isInsideCodeString(beforeOnLine)
      ) {
        event.preventDefault();
        const trimmedAfter = afterOnLine.trimEnd();
        const targetPos = start + trimmedAfter.length;
        if (trimmedAfter.endsWith(';')) {
          ta.setSelectionRange(targetPos, targetPos);
        } else {
          replaceCodeRange(ta, targetPos, targetPos, ';', targetPos + 1);
        }
        return;
      }
    }

    // Auto-closing pairs, selection wrapping, and closing-char skip-over.
    if (!hasCtrlOrMeta && !event.altKey && event.key.length === 1) {
      const ch = event.key;
      const prevChar = start > 0 ? value[start - 1] : '';
      const nextChar = end < value.length ? value[end] : '';

      if (!collapsed && CODE_PAIRS[ch]) {
        event.preventDefault();
        const selected = value.slice(start, end);
        replaceCodeRange(ta, start, end, ch + selected + CODE_PAIRS[ch], start + 1, end + 1);
        return;
      }

      if (collapsed) {
        const isQuote = ch === '"' || ch === "'" || ch === '`';
        if ((CODE_BRACKET_CLOSERS.has(ch) || isQuote) && nextChar === ch && prevChar !== '\\') {
          event.preventDefault();
          ta.setSelectionRange(start + 1, start + 1);
          return;
        }

        if (CODE_PAIRS[ch] && prevChar !== '\\') {
          if (isQuote) {
            const wordChar = /[\w\u4e00-\u9fff]/;
            const lineStart = value.lastIndexOf('\n', start - 1) + 1;
            const beforeOnLine = value.slice(lineStart, start);
            let unescapedCount = 0;
            for (let k = 0; k < beforeOnLine.length; k++) {
              if (beforeOnLine[k] === '\\') {
                k++;
                continue;
              }
              if (beforeOnLine[k] === ch) unescapedCount++;
            }
            if (prevChar !== ch && (unescapedCount % 2 === 0) && !wordChar.test(prevChar) && !wordChar.test(nextChar)) {
              event.preventDefault();
              replaceCodeRange(ta, start, end, ch + CODE_PAIRS[ch], start + 1);
              return;
            }
          } else if (!nextChar || /[\s)\]}.,;:]/.test(nextChar)) {
            event.preventDefault();
            replaceCodeRange(ta, start, end, ch + CODE_PAIRS[ch], start + 1);
            return;
          }
        }
      }
    }
  }

  function createCodeBlock(code = '', { tabLevel = 0, lang = '' } = {}) {
    const div = document.createElement('div');
    div.className = 'np-block np-code-block';
    div.dataset.type = 'code';
    div.dataset.lang = (lang || '').trim();
    div.dataset.code = cleanText(code);
    div.contentEditable = 'false';
    setCodeBlockTabLevel(div, tabLevel);

    const surface = document.createElement('div');
    surface.className = 'np-code-surface';

    const bar = document.createElement('div');
    bar.className = 'np-code-bar';

    const langBadge = document.createElement('span');
    langBadge.className = 'np-code-lang';

    const langInput = document.createElement('input');
    langInput.type = 'text';
    langInput.className = 'np-code-lang-input';
    langInput.spellcheck = false;
    langInput.autocomplete = 'off';
    langInput.placeholder = 'text';
    langInput.hidden = true;

    bar.append(langBadge, langInput);

    const body = document.createElement('div');
    body.className = 'np-code-body';

    const mirror = document.createElement('pre');
    mirror.className = 'np-code-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    const mirrorCode = document.createElement('code');
    mirror.appendChild(mirrorCode);

    const textarea = document.createElement('textarea');
    textarea.className = 'np-code-input';
    textarea.spellcheck = false;
    textarea.autocomplete = 'off';
    textarea.autocapitalize = 'off';
    textarea.setAttribute('autocorrect', 'off');
    textarea.wrap = 'off';
    textarea.rows = 1;
    textarea.placeholder = t('notepad.codePlaceholder');
    textarea.value = div.dataset.code;

    const updateLangBadge = () => {
      const current = (div.dataset.lang || '').trim();
      langBadge.textContent = current || 'text';
    };

    const syncMirror = () => {
      const val = cleanText(textarea.value);
      div.dataset.code = val;
      const useHighlight = isCodeHighlightLang(div.dataset.lang);
      div.classList.toggle('has-highlight', useHighlight);
      if (useHighlight) {
        mirrorCode.innerHTML = highlightCodeHtml(val, div.dataset.lang);
      } else {
        mirrorCode.textContent = val === '' || val.endsWith('\n') ? val + ' ' : val;
      }
    };
    updateLangBadge();
    syncMirror();

    let editingLang = false;
    const finishLangEdit = (commit) => {
      if (!editingLang) return;
      editingLang = false;
      if (commit) {
        const nextLang = langInput.value.trim().replace(/\s+/g, '');
        const normalized = nextLang.toLowerCase() === 'text' ? '' : nextLang;
        if (normalized !== div.dataset.lang) {
          div.dataset.lang = normalized;
          updateLangBadge();
          syncMirror();
          scheduleSave();
        }
      }
      langInput.hidden = true;
      langBadge.hidden = false;
    };

    langBadge.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      editingLang = true;
      langInput.value = div.dataset.lang || '';
      langBadge.hidden = true;
      langInput.hidden = false;
      langInput.focus();
      langInput.select();
    });

    langBadge.addEventListener('mousedown', (event) => {
      event.stopPropagation();
    });

    langInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finishLangEdit(true);
        textarea.focus();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finishLangEdit(false);
        textarea.focus();
      }
    });

    langInput.addEventListener('blur', () => {
      finishLangEdit(true);
    });

    textarea.addEventListener('input', () => {
      syncMirror();
      scheduleSave();
    });
    textarea.addEventListener('keydown', (event) => handleCodeKeydown(event, div, textarea));
    textarea.addEventListener('focus', () => {
      clearImageSelection();
      clearCloseSelection();
      div.classList.add('is-focused');
    });
    textarea.addEventListener('blur', () => {
      div.classList.remove('is-focused');
    });

    surface.addEventListener('click', (event) => {
      if (event.target.closest('.np-code-bar')) return;
      if (event.target !== textarea) {
        textarea.focus();
      }
    });

    body.append(mirror, textarea);
    surface.append(bar, body);
    div.appendChild(surface);
    return div;
  }

  return { createCodeBlock, setCodeBlockTabLevel };
}
