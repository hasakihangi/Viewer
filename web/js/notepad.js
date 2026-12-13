import { bridge, ui, state, mediaUrl, samePath, baseName, esc, saveNow } from './state.js';
import { openInputModal } from './pictures.js';

const SAVE_DELAY_MS = 3000;

function cleanText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');
}

function formatTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(blob);
  });
}

function extractBlockText(el) {
  if (!el) return '';
  if (el.dataset && el.dataset.type === 'math') {
    const tex = el.dataset.tex ?? '';
    return `$$\n${tex}\n$$`;
  }
  let out = '';
  const nodes = el.childNodes;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue || '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const tag = node.tagName;
      if (node.classList.contains('np-math-inline')) {
        out += '$' + (node.dataset.tex || '') + '$';
      } else if (tag === 'BR') {
        if (i < nodes.length - 1) out += '\n';
      } else if (!node.classList.contains('np-img-actions') && !node.classList.contains('np-close-label')) {
        out += extractBlockText(node);
      }
    }
  }
  return cleanText(out);
}

function splitInlineMath(text) {
  const parts = [];
  let buf = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    if (text[i] === '\\' && i + 1 < n && text[i + 1] === '$') {
      buf += '\\$';
      i += 2;
      continue;
    }
    if (text[i] === '$' && (i + 1 >= n || text[i + 1] !== '$')) {
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (text[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (text[j] === '\n') break;
        if (text[j] === '$' && (j + 1 >= n || text[j + 1] !== '$')) {
          found = j;
          break;
        }
        j++;
      }
      const tex = found > i + 1 ? text.slice(i + 1, found) : '';
      if (found > i + 1 && tex.trim().length > 0) {
        if (buf) {
          parts.push({ type: 'text', value: buf });
          buf = '';
        }
        parts.push({ type: 'math', tex });
        i = found + 1;
        continue;
      }
    }
    buf += text[i];
    i++;
  }

  if (buf) parts.push({ type: 'text', value: buf });
  return parts;
}

function renderInlineMathInto(block) {
  if (!block || block.dataset.type !== 'text' || !window.katex) return;
  if (block.querySelector('.np-math-inline')) return;

  const raw = extractBlockText(block);
  if (!raw || !raw.includes('$')) return;

  const parts = splitInlineMath(raw);
  if (!parts.some((p) => p.type === 'math')) return;

  block.innerHTML = '';
  for (const part of parts) {
    if (part.type === 'text') {
      block.appendChild(document.createTextNode(part.value));
    } else {
      const span = document.createElement('span');
      span.className = 'np-math-inline';
      span.contentEditable = 'false';
      span.dataset.tex = part.tex;
      try {
        span.innerHTML = window.katex.renderToString(part.tex, { displayMode: false, throwOnError: false });
      } catch {
        span.textContent = '$' + part.tex + '$';
      }
      block.appendChild(span);
    }
  }
}

function expandInlineMathIn(block) {
  if (!block || block.dataset.type !== 'text') return false;
  if (!block.querySelector('.np-math-inline')) return false;
  const raw = extractBlockText(block);
  block.textContent = raw;
  if (!raw) block.appendChild(document.createElement('br'));
  return true;
}

export function createNotepadController({
  editor,
  tail,
  statusEl,
  toastEl,
  sourceWindowId = '',
  onDirtyChange = null
}) {
  let rootDir = '';
  let notePath = '';
  let loaded = false;
  let dirty = false;
  let saveTimer = 0;
  let toastTimer = 0;
  let selectedImage = null;
  let selectedClose = null;
  let activeMathBlock = null;
  let lastFocusedTextBlock = null;
  let isComposing = false;

  function showToast(message) {
    if (!toastEl) return;
    clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function setDirty(val) {
    dirty = val;
    if (onDirtyChange) onDirtyChange(dirty);
  }

  function createTextBlock(text = '', renderMath = false) {
    const div = document.createElement('div');
    div.className = 'np-block np-text';
    div.dataset.type = 'text';
    if (text) {
      div.textContent = text;
      if (renderMath) renderInlineMathInto(div);
    } else {
      div.appendChild(document.createElement('br'));
    }
    return div;
  }

  function createHeadingBlock(level, text = '') {
    const clamped = Math.min(6, Math.max(1, Number(level) || 1));
    const div = document.createElement('div');
    div.className = `np-block np-heading np-h${clamped}`;
    div.dataset.type = 'heading';
    div.dataset.level = String(clamped);
    if (text) {
      div.textContent = text;
    } else {
      div.appendChild(document.createElement('br'));
    }
    return div;
  }

  function createCloseBlock(level) {
    const clamped = Math.min(6, Math.max(1, Number(level) || 1));
    const div = document.createElement('div');
    div.className = 'np-block np-close';
    div.dataset.type = 'close';
    div.dataset.level = String(clamped);
    div.contentEditable = 'false';

    const label = document.createElement('span');
    label.className = 'np-close-label';
    label.textContent = '<'.repeat(clamped);

    const line = document.createElement('span');
    line.className = 'np-close-line';
    line.setAttribute('aria-hidden', 'true');

    div.append(label, line);
    return div;
  }

  function createMathBlock(tex = '') {
    const div = document.createElement('div');
    div.className = 'np-block np-math-block';
    div.dataset.type = 'math';
    div.dataset.tex = cleanText(tex).trim();
    div.contentEditable = 'false';
    renderMathBlockDisplay(div);
    return div;
  }

  function renderMathBlockDisplay(block) {
    const tex = block.dataset.tex || '';
    block.innerHTML = '';
    block.classList.remove('is-editing');
    block.contentEditable = 'false';
    const preview = document.createElement('div');
    preview.className = 'np-math-preview';
    if (window.katex) {
      try {
        window.katex.render(tex || '\\text{空公式}', preview, { displayMode: true, throwOnError: false });
      } catch {
        preview.textContent = `$$${tex}$$`;
      }
    } else {
      preview.textContent = `$$${tex}$$`;
    }
    block.appendChild(preview);
  }

  function openMathBlockEditor(block) {
    if (!block || block.dataset.type !== 'math') return;
    if (activeMathBlock && activeMathBlock !== block) {
      commitMathBlockEditor(activeMathBlock);
    }
    activeMathBlock = block;
    block.classList.add('is-editing');
    block.innerHTML = '';

    const textarea = document.createElement('textarea');
    textarea.className = 'np-math-input';
    textarea.value = block.dataset.tex || '';
    textarea.rows = Math.max(2, Math.min(8, textarea.value.split('\n').length + 1));
    textarea.placeholder = '输入 LaTeX 公式（Esc 或点击外部完成渲染）';

    const commit = () => commitMathBlockEditor(block);
    textarea.addEventListener('blur', commit);
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        commit();
      }
    });
    textarea.addEventListener('input', () => {
      block.dataset.tex = cleanText(textarea.value);
      textarea.rows = Math.max(2, Math.min(10, textarea.value.split('\n').length + 1));
      scheduleSave();
    });

    block.appendChild(textarea);
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function commitMathBlockEditor(block) {
    if (!block || block.dataset.type !== 'math') return;
    const input = block.querySelector('.np-math-input');
    if (input) {
      block.dataset.tex = cleanText(input.value).trim();
    }
    if (activeMathBlock === block) activeMathBlock = null;
    if (!block.dataset.tex) {
      const replacement = createTextBlock('');
      block.replaceWith(replacement);
      scheduleSave();
      return;
    }
    renderMathBlockDisplay(block);
    scheduleSave();
  }

  function createImageBlock(file, fullPath) {
    const figure = document.createElement('figure');
    figure.className = 'np-block np-image';
    figure.dataset.type = 'image';
    figure.dataset.file = file || '';
    figure.dataset.path = fullPath || '';
    figure.contentEditable = 'false';

    const img = document.createElement('img');
    img.src = mediaUrl(fullPath);
    img.alt = '';
    img.draggable = false;
    img.dataset.file = file || '';
    img.dataset.path = fullPath || '';

    const actions = document.createElement('div');
    actions.className = 'np-img-actions';

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'np-img-btn';
    copyBtn.dataset.npAction = 'copy';
    copyBtn.textContent = '复制';
    copyBtn.title = '以位图复制到剪贴板';

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'np-img-btn danger';
    delBtn.dataset.npAction = 'delete';
    delBtn.textContent = '删除';
    delBtn.title = '删除图片';

    actions.append(copyBtn, delBtn);
    figure.append(img, actions);
    return figure;
  }

  function clearImageSelection() {
    if (selectedImage) {
      selectedImage.classList.remove('selected');
      selectedImage = null;
    }
  }

  function clearCloseSelection() {
    if (selectedClose) {
      selectedClose.classList.remove('selected');
      selectedClose = null;
    }
  }

  function clearAllInSelection() {
    for (const el of editor.querySelectorAll('.in-selection')) {
      el.classList.remove('in-selection');
    }
  }

  function selectImageBlock(el) {
    if (selectedImage === el) return;
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    if (el && el.dataset.type === 'image') {
      selectedImage = el;
      selectedImage.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function selectCloseBlock(el) {
    if (selectedClose === el) return;
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    if (el && el.dataset.type === 'close') {
      selectedClose = el;
      selectedClose.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function placeCaret(el, atEnd = true) {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR') {
      range.setStart(el, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(el);
      range.collapse(!atEnd);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function placeCaretAtOffset(el, charOffset) {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    let remaining = Math.max(0, charOffset);
    let placed = false;

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue ? node.nodeValue.length : 0;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= len;
    }

    if (!placed) {
      if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR') {
        range.setStart(el, 0);
      } else {
        range.selectNodeContents(el);
      }
      range.collapse(false);
    }

    sel.removeAllRanges();
    sel.addRange(range);
  }

  function getCaretOffsetIn(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !block.contains(sel.anchorNode)) return 0;
    const range = sel.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return cleanText(probe.toString()).length;
  }

  function currentBlock() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.anchorNode;
    if (!node || !editor.contains(node)) return null;
    if (node === editor) {
      const idx = Math.min(sel.anchorOffset, Math.max(0, editor.children.length - 1));
      return editor.children[idx] || null;
    }
    while (node && node.parentNode !== editor) {
      node = node.parentNode;
    }
    return node instanceof HTMLElement ? node : null;
  }

  function isCaretAtStartOf(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.startContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().length === 0;
  }

  function syncActiveTextBlockMath() {
    const block = currentBlock();
    if (lastFocusedTextBlock && lastFocusedTextBlock !== block && lastFocusedTextBlock.parentNode === editor) {
      renderInlineMathInto(lastFocusedTextBlock);
    }
    if (block && block.dataset.type === 'text') {
      if (block.querySelector('.np-math-inline')) {
        const offset = getCaretOffsetIn(block);
        if (expandInlineMathIn(block)) {
          placeCaretAtOffset(block, offset);
        }
      }
      lastFocusedTextBlock = block;
    } else {
      lastFocusedTextBlock = null;
    }
  }

  function ensureStructure() {
    const children = Array.from(editor.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = cleanText(child.nodeValue || '');
        editor.replaceChild(createTextBlock(text), child);
      } else if (child.nodeType === Node.ELEMENT_NODE && !child.classList.contains('np-block')) {
        const text = extractBlockText(child);
        editor.replaceChild(createTextBlock(text), child);
      }
    }

    if (editor.children.length === 0) {
      editor.appendChild(createTextBlock(''));
    } else {
      const last = editor.lastElementChild;
      if (last && (last.dataset.type === 'image' || last.dataset.type === 'close' || last.dataset.type === 'math')) {
        editor.appendChild(createTextBlock(''));
      }
    }
    updateEmptyState();
  }

  function serializeDom() {
    const blocks = [];
    for (const child of editor.children) {
      const type = child.dataset.type;
      if (type === 'image') {
        const file = child.dataset.file || '';
        const path = child.dataset.path || '';
        if (file) blocks.push({ type: 'image', file, path });
      } else if (type === 'heading') {
        blocks.push({
          type: 'heading',
          level: Number(child.dataset.level) || 1,
          text: extractBlockText(child)
        });
      } else if (type === 'close') {
        blocks.push({
          type: 'close',
          level: Number(child.dataset.level) || 1
        });
      } else if (type === 'math') {
        blocks.push({
          type: 'math',
          text: child.dataset.tex || ''
        });
      } else {
        blocks.push({
          type: 'text',
          text: extractBlockText(child)
        });
      }
    }

    if (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '') {
      return [];
    }
    return blocks;
  }

  function serializeForStorage(blocks) {
    const out = [];
    for (const block of blocks) {
      if (block.type === 'math') {
        out.push({ type: 'text', text: `$$\n${block.text || ''}\n$$` });
      } else {
        out.push(block);
      }
    }
    return out;
  }

  function updateEmptyState() {
    const blocks = serializeDom();
    const isEmpty = blocks.length === 0 || (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '');
    editor.classList.toggle('is-empty', isEmpty);
  }

  function renderBlocks(blocks) {
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    activeMathBlock = null;
    lastFocusedTextBlock = null;
    editor.innerHTML = '';

    if (!Array.isArray(blocks) || blocks.length === 0) {
      editor.appendChild(createTextBlock(''));
      updateEmptyState();
      return;
    }

    for (const block of blocks) {
      if (!block) continue;
      if (block.type === 'heading') {
        editor.appendChild(createHeadingBlock(block.level || 1, block.text || ''));
      } else if (block.type === 'close') {
        editor.appendChild(createCloseBlock(block.level || 1));
      } else if (block.type === 'image') {
        if (block.file && block.path) {
          editor.appendChild(createImageBlock(block.file, block.path));
        }
      } else {
        const lines = cleanText(block.text || '').split('\n');
        let inMath = false;
        let mathLines = [];
        for (const line of lines) {
          if (!inMath && line.trim() === '$$') {
            inMath = true;
            mathLines = [];
            continue;
          }
          if (inMath) {
            if (line.trim() === '$$') {
              editor.appendChild(createMathBlock(mathLines.join('\n')));
              inMath = false;
              mathLines = [];
            } else {
              mathLines.push(line);
            }
            continue;
          }
          const singleMath = line.match(/^\s*\$\$(.+)\$\$\s*$/);
          if (singleMath) {
            editor.appendChild(createMathBlock(singleMath[1]));
          } else {
            editor.appendChild(createTextBlock(line, true));
          }
        }
        if (inMath) {
          editor.appendChild(createTextBlock('$$', false));
          for (const ml of mathLines) editor.appendChild(createTextBlock(ml, false));
        }
      }
    }

    ensureStructure();
  }

  function scheduleSave() {
    if (!loaded || !notePath) return;
    setDirty(true);
    updateEmptyState();
    setStatus('未保存…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveNowAsync();
    }, SAVE_DELAY_MS);
  }

  async function saveNowAsync() {
    clearTimeout(saveTimer);
    if (!loaded || !dirty || !rootDir || !notePath) return;
    setDirty(false);
    setStatus('保存中…');
    const blocks = serializeForStorage(serializeDom());
    try {
      const raw = await bridge.notepadSaveNote(JSON.stringify({
        rootDir,
        notePath,
        sourceWindowId,
        blocks
      }));
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        setStatus('已自动保存 ' + formatTime());
      } else {
        setDirty(true);
        setStatus('保存失败');
      }
    } catch {
      setDirty(true);
      setStatus('保存失败');
    }
  }

  async function loadNote(newRootDir, newNotePath) {
    if (dirty && notePath && (!samePath(notePath, newNotePath) || !samePath(rootDir, newRootDir))) {
      await saveNowAsync();
    }
    clearTimeout(saveTimer);
    rootDir = newRootDir || '';
    notePath = newNotePath || '';
    loaded = false;
    setDirty(false);

    if (!rootDir || !notePath) {
      renderBlocks([]);
      setStatus('');
      return { ok: false };
    }

    setStatus('正在载入…');
    try {
      const raw = await bridge.notepadLoadNote(rootDir, notePath);
      const res = JSON.parse(raw || '{}');
      if (!res.ok) {
        renderBlocks([]);
        setStatus('载入失败');
        return res;
      }
      notePath = res.notePath || notePath;
      renderBlocks(Array.isArray(res.blocks) ? res.blocks : []);
      loaded = true;
      setDirty(false);
      setStatus('已自动保存');
      return res;
    } catch {
      renderBlocks([]);
      setStatus('载入失败');
      return { ok: false };
    }
  }

  function maybeConvertHeading(block) {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block);
    const match = text.match(/^(>{1,6}) (.*)$/);
    if (!match) return false;

    const level = match[1].length;
    const rest = match[2];
    const heading = createHeadingBlock(level, rest);
    block.replaceWith(heading);
    placeCaret(heading, true);
    return true;
  }

  function maybeConvertSingleLineMath(block) {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block).trim();
    const match = text.match(/^\$\$(.+)\$\$$/);
    if (!match || !match[1].trim()) return false;
    const mathBlock = createMathBlock(match[1]);
    const next = createTextBlock('');
    block.replaceWith(mathBlock);
    mathBlock.after(next);
    ensureStructure();
    placeCaret(next, false);
    scheduleSave();
    return true;
  }

  function insertImageBlockAtCaret(file, fullPath) {
    const imgBlock = createImageBlock(file, fullPath);
    const block = currentBlock();

    if (block && block.parentNode === editor) {
      if (block.dataset.type === 'text' && extractBlockText(block) === '') {
        editor.replaceChild(imgBlock, block);
      } else {
        block.after(imgBlock);
      }
    } else {
      editor.appendChild(imgBlock);
    }

    let next = imgBlock.nextElementSibling;
    if (!next || next.dataset.type === 'image' || next.dataset.type === 'close' || next.dataset.type === 'math') {
      next = createTextBlock('');
      imgBlock.after(next);
    }

    clearImageSelection();
    clearCloseSelection();
    ensureStructure();
    placeCaret(next, false);
    next.scrollIntoView({ block: 'nearest' });
    scheduleSave();
  }

  async function pasteImageFromClipboard(clipboardData) {
    if (!rootDir || !notePath) return false;
    try {
      const raw = await bridge.notepadPasteImage(rootDir, notePath);
      const res = JSON.parse(raw || '{}');
      if (res.ok && res.file && res.path) {
        insertImageBlockAtCaret(res.file, res.path);
        return true;
      }
    } catch {
      // Fall back to WebView clipboardData below.
    }

    if (clipboardData && clipboardData.items) {
      for (const item of clipboardData.items) {
        if (item.type && item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (!blob) continue;
          try {
            const dataUrl = await readBlobAsDataUrl(blob);
            const raw = await bridge.notepadSaveImageData(rootDir, notePath, dataUrl);
            const res = JSON.parse(raw || '{}');
            if (res.ok && res.file && res.path) {
              insertImageBlockAtCaret(res.file, res.path);
              return true;
            }
          } catch {
            // Try next item.
          }
        }
      }
    }
    return false;
  }

  function insertPlainTextAtCaret(rawText) {
    const text = cleanText(rawText);
    if (!text) return;

    const lines = text.split('\n');
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      const last = editor.lastElementChild || createTextBlock('');
      if (!last.parentNode) editor.appendChild(last);
      placeCaret(last, true);
    }

    const activeSel = window.getSelection();
    if (!activeSel || activeSel.rangeCount === 0) return;

    const range = activeSel.getRangeAt(0);
    if (!range.collapsed) range.deleteContents();

    let block = currentBlock();
    if (!block || block.dataset.type === 'image' || block.dataset.type === 'close' || block.dataset.type === 'math') {
      block = createTextBlock('');
      editor.appendChild(block);
      placeCaret(block, false);
    }

    if (lines.length === 1) {
      const currentRange = activeSel.getRangeAt(0);
      if (block.childNodes.length === 1 && block.firstChild.nodeName === 'BR') {
        block.innerHTML = '';
        currentRange.setStart(block, 0);
        currentRange.collapse(true);
      }
      const textNode = document.createTextNode(lines[0]);
      currentRange.insertNode(textNode);
      currentRange.setStartAfter(textNode);
      currentRange.collapse(true);
      activeSel.removeAllRanges();
      activeSel.addRange(currentRange);
      if (!maybeConvertHeading(block)) maybeConvertSingleLineMath(block);
      scheduleSave();
      return;
    }

    const currentRange = activeSel.getRangeAt(0);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(block);
    afterRange.setStart(currentRange.endContainer, currentRange.endOffset);
    const trailingText = cleanText(afterRange.toString());
    afterRange.deleteContents();

    const leadingText = extractBlockText(block);
    const firstLine = leadingText + lines[0];
    if (block.dataset.type === 'heading') {
      block.textContent = firstLine;
      if (!firstLine) block.appendChild(document.createElement('br'));
    } else {
      const headingMatch = firstLine.match(/^(>{1,6}) (.*)$/);
      if (headingMatch) {
        const h = createHeadingBlock(headingMatch[1].length, headingMatch[2]);
        editor.replaceChild(h, block);
        block = h;
      } else {
        block.textContent = firstLine;
        if (!firstLine) block.appendChild(document.createElement('br'));
      }
    }

    let cursorTarget = block;
    for (let i = 1; i < lines.length; i++) {
      const isLast = i === lines.length - 1;
      const lineText = isLast ? lines[i] + trailingText : lines[i];
      const headingMatch = lineText.match(/^(>{1,6}) (.*)$/);
      const closeMatch = lineText.match(/^(<{1,6})\s*$/);
      let nextBlock;
      if (headingMatch) nextBlock = createHeadingBlock(headingMatch[1].length, headingMatch[2]);
      else if (closeMatch) nextBlock = createCloseBlock(closeMatch[1].length);
      else nextBlock = createTextBlock(lineText, true);
      cursorTarget.after(nextBlock);
      cursorTarget = nextBlock;
    }

    ensureStructure();
    if (cursorTarget.dataset.type === 'close') {
      const after = cursorTarget.nextElementSibling || createTextBlock('');
      if (!after.parentNode) cursorTarget.after(after);
      placeCaret(after, false);
    } else {
      placeCaret(cursorTarget, true);
      cursorTarget.scrollIntoView({ block: 'nearest' });
    }
    scheduleSave();
  }

  function extractSelectionPayload(fragment) {
    const images = [];
    const pieces = [];

    function walkNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        pieces.push(cleanText(node.nodeValue || ''));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.classList.contains('np-img-actions')) return;

      if (node.classList.contains('np-math-inline')) {
        pieces.push('$' + (node.dataset.tex || '') + '$');
        return;
      }

      if (node.dataset.type === 'math' || node.classList.contains('np-math-block')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
        pieces.push(`$$\n${node.dataset.tex || ''}\n$$\n`);
        return;
      }

      if (node.dataset.type === 'close' || node.classList.contains('np-close')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
        const level = Math.min(6, Math.max(1, Number(node.dataset.level) || 1));
        pieces.push('<'.repeat(level) + '\n');
        return;
      }

      if (node.dataset.type === 'image' || node.classList.contains('np-image')) {
        const src = node.dataset.file || node.dataset.path || '';
        if (src) {
          images.push(src);
          pieces.push(`picture-${images.length}`);
        }
        return;
      }

      if (node.tagName === 'IMG') {
        const src = node.dataset.file || node.dataset.path || '';
        if (src) {
          images.push(src);
          pieces.push(`picture-${images.length}`);
        }
        return;
      }

      if (node.tagName === 'BR') {
        pieces.push('\n');
        return;
      }

      if (node.classList.contains('np-block')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
          pieces.push('\n');
        }
        if (node.dataset.type === 'heading') {
          const level = Math.min(6, Math.max(1, Number(node.dataset.level) || 1));
          pieces.push('>'.repeat(level) + ' ' + extractBlockText(node));
        } else {
          pieces.push(extractBlockText(node));
        }
        pieces.push('\n');
        return;
      }

      for (const child of node.childNodes) walkNode(child);
    }

    for (const child of fragment.childNodes) walkNode(child);
    return { text: pieces.join('').replace(/\n+$/, ''), images };
  }

  function buildAllPayload() {
    const blocks = serializeDom();
    const images = [];
    const lines = [];

    for (const block of blocks) {
      if (block.type === 'image') {
        images.push(block.file || block.path);
        lines.push(`picture-${images.length}`);
      } else if (block.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(block.level) || 1));
        lines.push('>'.repeat(level) + ' ' + (block.text || ''));
      } else if (block.type === 'close') {
        const level = Math.min(6, Math.max(1, Number(block.level) || 1));
        lines.push('<'.repeat(level));
      } else if (block.type === 'math') {
        lines.push(`$$\n${block.text || ''}\n$$`);
      } else {
        lines.push(block.text || '');
      }
    }

    return { text: lines.join('\n'), images };
  }

  async function copySingleImage(fileOrPath) {
    if (!fileOrPath || !rootDir || !notePath) return;
    try {
      const raw = await bridge.notepadCopyImage(rootDir, notePath, fileOrPath);
      const res = JSON.parse(raw || '{}');
      if (res.ok) showToast('已复制图片到剪贴板（位图）');
      else showToast('复制图片失败');
    } catch {
      showToast('复制图片失败');
    }
  }

  async function copyMixedPayload(text, images) {
    if (!rootDir || !notePath) return;
    if (images.length === 1 && text.trim() === 'picture-1') {
      await copySingleImage(images[0]);
      return;
    }

    if (images.length > 0) {
      showToast(`正在写入 ${images.length} 张图片与文字到剪贴板…`);
    }

    try {
      const raw = await bridge.notepadCopyMixed(JSON.stringify({ rootDir, notePath, text, images }));
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        if (images.length > 0 && text.length > 0) {
          showToast(`已逆序写入 ${images.length} 张图片并复制文字（Win+V 正序可见）`);
        } else if (images.length > 1) {
          showToast(`已逆序写入 ${images.length} 张图片到剪贴板`);
        } else {
          showToast('已复制文字到剪贴板');
        }
      } else {
        showToast('复制失败');
      }
    } catch {
      showToast('复制失败');
    }
  }

  function deleteBlockAndFocus(block) {
    if (!block) return;
    const focusTarget = block.nextElementSibling || block.previousElementSibling;
    if (selectedImage === block) clearImageSelection();
    if (selectedClose === block) clearCloseSelection();
    block.remove();
    ensureStructure();
    const target = focusTarget && focusTarget.parentNode === editor
      ? focusTarget
      : editor.lastElementChild;
    if (target && target.dataset.type !== 'image' && target.dataset.type !== 'close' && target.dataset.type !== 'math') {
      placeCaret(target, false);
    }
    scheduleSave();
  }

  function updateVisualSelectionHighlights() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !editor.contains(sel.anchorNode)) {
      clearAllInSelection();
      return;
    }
    clearImageSelection();
    clearCloseSelection();
    const range = sel.getRangeAt(0);
    for (const img of editor.querySelectorAll('.np-image')) {
      let inside = false;
      try {
        inside = range.intersectsNode(img);
      } catch {
        inside = false;
      }
      img.classList.toggle('in-selection', inside);
    }
  }

  function handleTabIndent(shiftKey) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);

    const blocks = [];
    for (const child of editor.children) {
      if (child.dataset.type === 'text' && range.intersectsNode(child)) {
        blocks.push(child);
      }
    }

    if (blocks.length > 1 || (!range.collapsed && blocks.length === 1)) {
      for (const b of blocks) {
        const text = extractBlockText(b);
        if (shiftKey) {
          const next = text.startsWith('\t') ? text.slice(1) : text.replace(/^ {1,4}/, '');
          b.textContent = next;
          if (!next) b.appendChild(document.createElement('br'));
        } else {
          b.textContent = '\t' + text;
        }
      }
      scheduleSave();
      return;
    }

    const block = currentBlock();
    if (!block || block.dataset.type !== 'text') return;

    if (shiftKey) {
      const offset = getCaretOffsetIn(block);
      const text = extractBlockText(block);
      let removed = 0;
      let next = text;
      if (text.startsWith('\t')) {
        next = text.slice(1);
        removed = 1;
      } else {
        const m = text.match(/^ {1,4}/);
        if (m) {
          next = text.slice(m[0].length);
          removed = m[0].length;
        }
      }
      if (removed > 0) {
        block.textContent = next;
        if (!next) block.appendChild(document.createElement('br'));
        placeCaretAtOffset(block, Math.max(0, offset - removed));
        scheduleSave();
      }
      return;
    }

    if (!range.collapsed) range.deleteContents();
    if (block.childNodes.length === 1 && block.firstChild.nodeName === 'BR') {
      block.innerHTML = '';
      range.setStart(block, 0);
      range.collapse(true);
    }
    const tabNode = document.createTextNode('\t');
    range.insertNode(tabNode);
    range.setStartAfter(tabNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    scheduleSave();
  }

  function handleEnterInBlock(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    if (block.dataset.type === 'heading') {
      const range = sel.getRangeAt(0);
      if (!range.collapsed) range.deleteContents();
      const after = document.createRange();
      after.selectNodeContents(block);
      after.setStart(range.endContainer, range.endOffset);
      const trailing = cleanText(after.toString());
      after.deleteContents();
      if (extractBlockText(block) === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
      }
      const next = createTextBlock(trailing);
      block.after(next);
      placeCaret(next, false);
      next.scrollIntoView({ block: 'nearest' });
      scheduleSave();
      return;
    }

    if (block.dataset.type === 'text') {
      const fullText = extractBlockText(block);
      const closeMatch = fullText.trim().match(/^(<{1,6})$/);
      if (closeMatch) {
        const closeBlock = createCloseBlock(closeMatch[1].length);
        const next = createTextBlock('');
        block.replaceWith(closeBlock);
        closeBlock.after(next);
        ensureStructure();
        placeCaret(next, false);
        next.scrollIntoView({ block: 'nearest' });
        scheduleSave();
        return;
      }

      if (fullText.trim() === '$$') {
        const mathBlock = createMathBlock('');
        block.replaceWith(mathBlock);
        ensureStructure();
        openMathBlockEditor(mathBlock);
        scheduleSave();
        return;
      }

      const range = sel.getRangeAt(0);
      if (!range.collapsed) range.deleteContents();
      const after = document.createRange();
      after.selectNodeContents(block);
      after.setStart(range.endContainer, range.endOffset);
      const trailing = cleanText(after.toString());
      after.deleteContents();

      const leading = extractBlockText(block);
      if (leading === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
      }

      const indent = (leading.match(/^[\t ]*/) || [''])[0];
      const next = createTextBlock(indent + trailing);
      block.after(next);
      placeCaretAtOffset(next, indent.length);
      next.scrollIntoView({ block: 'nearest' });
      scheduleSave();
    }
  }

  function bind() {
    editor.addEventListener('compositionstart', () => { isComposing = true; });
    editor.addEventListener('compositionend', () => { isComposing = false; });

    editor.addEventListener('input', () => {
      if (isComposing) return;
      clearImageSelection();
      clearCloseSelection();
      clearAllInSelection();
      ensureStructure();
      const block = currentBlock();
      if (block && block.dataset.type === 'text') {
        if (!maybeConvertHeading(block)) maybeConvertSingleLineMath(block);
      }
      scheduleSave();
    });

    editor.addEventListener('click', (event) => {
      const actionBtn = event.target.closest('[data-np-action]');
      if (actionBtn) {
        event.preventDefault();
        event.stopPropagation();
        const figure = actionBtn.closest('.np-image');
        if (!figure) return;
        const action = actionBtn.dataset.npAction;
        if (action === 'copy') copySingleImage(figure.dataset.file || figure.dataset.path);
        else if (action === 'delete') deleteBlockAndFocus(figure);
        return;
      }

      const figure = event.target.closest('.np-image');
      if (figure) {
        event.preventDefault();
        selectImageBlock(figure);
        return;
      }

      const closeEl = event.target.closest('.np-close');
      if (closeEl) {
        event.preventDefault();
        selectCloseBlock(closeEl);
        return;
      }

      const mathBlock = event.target.closest('.np-math-block');
      if (mathBlock) {
        if (!mathBlock.classList.contains('is-editing')) {
          event.preventDefault();
          openMathBlockEditor(mathBlock);
        }
        return;
      }

      clearImageSelection();
      clearCloseSelection();
      setTimeout(syncActiveTextBlockMath, 0);
    });

    editor.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!editor.contains(document.activeElement) && lastFocusedTextBlock && lastFocusedTextBlock.parentNode === editor) {
          renderInlineMathInto(lastFocusedTextBlock);
          lastFocusedTextBlock = null;
        }
      }, 0);
    });

    document.addEventListener('selectionchange', () => {
      if (!editor.contains(document.activeElement) && document.activeElement !== editor) return;
      updateVisualSelectionHighlights();
      syncActiveTextBlockMath();
    });

    editor.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyA') {
        event.preventDefault();
        clearImageSelection();
        clearCloseSelection();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        updateVisualSelectionHighlights();
        return;
      }

      if (selectedImage) {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.code === 'KeyC') {
          event.preventDefault();
          copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
          return;
        }
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault();
          deleteBlockAndFocus(selectedImage);
          return;
        }
        if (event.key === 'Enter' || event.key === 'ArrowDown') {
          event.preventDefault();
          let next = selectedImage.nextElementSibling;
          if (!next || next.dataset.type === 'image' || next.dataset.type === 'close') {
            next = createTextBlock('');
            selectedImage.after(next);
            scheduleSave();
          }
          clearImageSelection();
          placeCaret(next, false);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          let prev = selectedImage.previousElementSibling;
          if (!prev || prev.dataset.type === 'image' || prev.dataset.type === 'close') {
            prev = createTextBlock('');
            selectedImage.before(prev);
            scheduleSave();
          }
          clearImageSelection();
          placeCaret(prev, true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          clearImageSelection();
          return;
        }
      }

      if (selectedClose) {
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault();
          deleteBlockAndFocus(selectedClose);
          return;
        }
        if (event.key === 'Enter' || event.key === 'ArrowDown') {
          event.preventDefault();
          const next = selectedClose.nextElementSibling;
          clearCloseSelection();
          if (next && next.dataset.type !== 'image' && next.dataset.type !== 'close') placeCaret(next, false);
          return;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          const prev = selectedClose.previousElementSibling;
          clearCloseSelection();
          if (prev && prev.dataset.type !== 'image' && prev.dataset.type !== 'close') placeCaret(prev, true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          clearCloseSelection();
          return;
        }
      }

      if (event.key === 'Tab') {
        event.preventDefault();
        handleTabIndent(event.shiftKey);
        return;
      }

      const block = currentBlock();
      if (!block) return;

      if (event.key === 'Enter' && !event.shiftKey) {
        if (block.dataset.type === 'heading' || block.dataset.type === 'text') {
          event.preventDefault();
          handleEnterInBlock(block);
          return;
        }
      }

      if (event.key === 'Backspace') {
        if (block.dataset.type === 'text') {
          const text = extractBlockText(block);
          const offset = getCaretOffsetIn(block);
          if (offset > 0 && /^[\t ]+$/.test(text.slice(0, offset)) && text.length === offset) {
            if (text.endsWith('\t')) {
              event.preventDefault();
              const next = text.slice(0, -1);
              block.textContent = next;
              if (!next) block.appendChild(document.createElement('br'));
              placeCaretAtOffset(block, next.length);
              scheduleSave();
              return;
            }
          }
        }

        if (isCaretAtStartOf(block)) {
          if (block.dataset.type === 'heading') {
            event.preventDefault();
            const text = extractBlockText(block);
            const plain = createTextBlock(text);
            block.replaceWith(plain);
            placeCaret(plain, false);
            scheduleSave();
            return;
          }

          const prev = block.previousElementSibling;
          if (prev && prev.dataset.type === 'image') {
            event.preventDefault();
            selectImageBlock(prev);
            return;
          }
          if (prev && prev.dataset.type === 'close') {
            event.preventDefault();
            selectCloseBlock(prev);
            return;
          }
        }
      }
    });

    editor.addEventListener('paste', async (event) => {
      event.preventDefault();
      clearImageSelection();
      clearCloseSelection();

      const clipboardData = event.clipboardData;
      const plain = clipboardData ? clipboardData.getData('text/plain') : '';
      const hasImageItem = !!(clipboardData && clipboardData.items && Array.from(clipboardData.items).some((item) => item.type && item.type.startsWith('image/')));

      if (hasImageItem || !plain) {
        const pastedImage = await pasteImageFromClipboard(clipboardData);
        if (pastedImage) return;
      }

      if (plain) insertPlainTextAtCaret(plain);
    });

    editor.addEventListener('copy', (event) => {
      const sel = window.getSelection();
      const hasRangeSelection = !!(sel && sel.rangeCount > 0 && !sel.isCollapsed && editor.contains(sel.anchorNode));

      if (!hasRangeSelection && selectedImage) {
        event.preventDefault();
        copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
        return;
      }

      if (!hasRangeSelection) return;

      const range = sel.getRangeAt(0);
      const fragment = range.cloneContents();
      const { text, images } = extractSelectionPayload(fragment);

      if (images.length === 0) {
        event.preventDefault();
        if (event.clipboardData) event.clipboardData.setData('text/plain', text);
        return;
      }

      event.preventDefault();
      copyMixedPayload(text, images);
    });

    if (tail) {
      tail.addEventListener('click', () => {
        clearImageSelection();
        clearCloseSelection();
        ensureStructure();
        const last = editor.lastElementChild;
        editor.focus({ preventScroll: true });
        if (last && last.dataset.type !== 'image' && last.dataset.type !== 'close' && last.dataset.type !== 'math') {
          placeCaret(last, true);
        }
      });
    }
  }

  return {
    bind,
    loadNote,
    saveNowAsync,
    buildAllPayload,
    copyMixedPayload,
    showToast,
    setStatus,
    renderBlocks,
    insertImageBlockAtCaret,
    getState: () => ({ rootDir, notePath, loaded, dirty }),
    clearAll: async () => {
      if (!rootDir || !notePath) return;
      clearTimeout(saveTimer);
      setDirty(false);
      await bridge.notepadClearNote(rootDir, notePath);
      renderBlocks([]);
      setStatus('已清空');
      showToast('已清空笔记和图片');
      placeCaret(editor.firstElementChild, false);
    }
  };
}

// ============================================================================
// Main Window Note Pad + Lazy Directory Tree
// ============================================================================

let mainController = null;
const expandedFolders = new Set();
let treeMenuTarget = null;

function norm(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

export function hideNotepadTreeMenu() {
  if (!ui.notepadTreeMenu) return;
  ui.notepadTreeMenu.hidden = true;
  treeMenuTarget = null;
}

function updateMainViewVisibility() {
  const hasRoot = !!state.notepadRootDirectory;
  const hasNote = hasRoot && !!state.notepadLastNotePath;

  if (ui.notepadSetup) ui.notepadSetup.hidden = hasRoot;
  if (ui.notepadEmptyPick) ui.notepadEmptyPick.hidden = !hasRoot || hasNote;
  if (ui.notepadScroll) ui.notepadScroll.hidden = !hasNote;
  if (ui.notepadPopoutBtn) ui.notepadPopoutBtn.hidden = !hasNote;
  if (ui.notepadCopyAllBtn) ui.notepadCopyAllBtn.hidden = !hasNote;
  if (ui.notepadOpenDirBtn) ui.notepadOpenDirBtn.hidden = !hasRoot;
  if (ui.notepadClearBtn) ui.notepadClearBtn.hidden = !hasNote;

  if (ui.notepadTitle) {
    if (hasNote) {
      const stem = baseName(state.notepadLastNotePath).replace(/\.txt$/i, '');
      ui.notepadTitle.innerHTML = `${esc(stem)} <span class="exp-badge">实验</span>`;
    } else {
      ui.notepadTitle.innerHTML = `Note Pad <span class="exp-badge">实验</span>`;
    }
  }

  if (ui.notepadTreeRootLabel) {
    if (hasRoot) {
      ui.notepadTreeRootLabel.hidden = false;
      ui.notepadTreeRootLabel.textContent = baseName(state.notepadRootDirectory) || state.notepadRootDirectory;
      ui.notepadTreeRootLabel.title = state.notepadRootDirectory;
    } else {
      ui.notepadTreeRootLabel.hidden = true;
      ui.notepadTreeRootLabel.textContent = '';
    }
  }
}

function renderTreeNodesHtml(folders, notes, depth) {
  const pad = 6 + depth * 14;
  let html = '';
  for (const f of folders) {
    const isExpanded = expandedFolders.has(norm(f.path));
    const chevron = f.hasChildren ? (isExpanded ? '▾' : '▸') : '·';
    html += `<div class="np-tree-folder" data-folder-path="${esc(f.path)}">
      <button type="button" class="np-tree-row np-tree-dir-btn" style="padding-left:${pad}px" data-np-folder="${esc(f.path)}" title="${esc(f.path)}">
        <span class="np-tree-chevron">${chevron}</span>
        <span class="np-tree-icon">📁</span>
        <span class="np-tree-name">${esc(f.name)}</span>
      </button>
      <div class="np-tree-children"${isExpanded ? '' : ' hidden'}></div>
    </div>`;
  }
  for (const n of notes) {
    const active = samePath(state.notepadLastNotePath, n.path);
    html += `<button type="button" class="np-tree-row np-tree-note-btn${active ? ' active' : ''}" style="padding-left:${pad}px" data-np-note="${esc(n.path)}" title="${esc(n.path)}">
      <span class="np-tree-chevron"></span>
      <span class="np-tree-icon">📄</span>
      <span class="np-tree-name">${esc(n.name)}</span>
    </button>`;
  }
  return html;
}

async function loadTreeChildren(folderPath, container, depth) {
  if (!state.notepadRootDirectory || !container) return;
  try {
    const raw = await bridge.notepadListTree(state.notepadRootDirectory, folderPath || '');
    const res = JSON.parse(raw || '{}');
    if (!res.ok) {
      container.innerHTML = '<p class="side-empty">无法读取目录</p>';
      return;
    }
    const folders = Array.isArray(res.folders) ? res.folders : [];
    const notes = Array.isArray(res.notes) ? res.notes : [];
    if (folders.length === 0 && notes.length === 0 && depth === 0) {
      container.innerHTML = '<p class="side-empty">空文件夹，点击 + 新建笔记</p>';
      return;
    }
    container.innerHTML = renderTreeNodesHtml(folders, notes, depth);

    for (const f of folders) {
      if (expandedFolders.has(norm(f.path))) {
        const subEl = container.querySelector(`.np-tree-folder[data-folder-path="${CSS.escape(f.path)}"] > .np-tree-children`);
        if (subEl) {
          subEl.hidden = false;
          await loadTreeChildren(f.path, subEl, depth + 1);
        }
      }
    }
  } catch {
    container.innerHTML = '<p class="side-empty">目录读取失败</p>';
  }
}

export async function refreshNotepadTree() {
  if (!ui.notepadTree) return;
  if (!state.notepadRootDirectory) {
    ui.notepadTree.innerHTML = '<p class="side-empty">未关联文件夹</p>';
    return;
  }
  await loadTreeChildren('', ui.notepadTree, 0);
}

function markActiveNoteInTree() {
  if (!ui.notepadTree) return;
  for (const btn of ui.notepadTree.querySelectorAll('.np-tree-note-btn')) {
    btn.classList.toggle('active', samePath(btn.dataset.npNote, state.notepadLastNotePath));
  }
}

async function openNote(notePath) {
  if (!state.notepadRootDirectory || !notePath || !mainController) return;
  state.notepadLastNotePath = notePath;
  saveNow();
  updateMainViewVisibility();
  markActiveNoteInTree();
  const res = await mainController.loadNote(state.notepadRootDirectory, notePath);
  if (!res.ok && res.reason === 'missing-note') {
    state.notepadLastNotePath = '';
    saveNow();
    updateMainViewVisibility();
    await refreshNotepadTree();
  }
}

async function pickWorkspaceFolder() {
  const chosen = await bridge.pickSingleFolder('选择 Note Pad 笔记文件夹');
  if (!chosen) return;
  if (mainController) await mainController.saveNowAsync();
  state.notepadRootDirectory = chosen;
  state.notepadLastNotePath = '';
  expandedFolders.clear();
  saveNow();
  updateMainViewVisibility();
  await refreshNotepadTree();
}

function promptNewNote(parentDir) {
  if (!state.notepadRootDirectory) return;
  const targetDir = parentDir || state.notepadRootDirectory;
  openInputModal({
    title: '新建笔记',
    placeholder: '输入笔记名称（无需后缀）',
    confirmText: '创建',
    onSubmit: async (value) => {
      const raw = await bridge.notepadCreateNote(state.notepadRootDirectory, targetDir, value);
      const res = JSON.parse(raw || '{}');
      if (!res.ok) {
        if (res.reason === 'exists') return '同名笔记已存在';
        return '名称无效或无法创建（不能以 .note 结尾）';
      }
      if (parentDir) expandedFolders.add(norm(parentDir));
      await refreshNotepadTree();
      await openNote(res.path);
      return '';
    }
  });
}

function promptNewFolder(parentDir) {
  if (!state.notepadRootDirectory) return;
  const targetDir = parentDir || state.notepadRootDirectory;
  openInputModal({
    title: '新建文件夹',
    placeholder: '输入文件夹名称',
    confirmText: '创建',
    onSubmit: async (value) => {
      const raw = await bridge.notepadCreateFolder(state.notepadRootDirectory, targetDir, value);
      const res = JSON.parse(raw || '{}');
      if (!res.ok) {
        if (res.reason === 'exists') return '同名文件夹已存在';
        return '名称无效或无法创建（不能以 .note 结尾）';
      }
      if (parentDir) expandedFolders.add(norm(parentDir));
      expandedFolders.add(norm(res.path));
      await refreshNotepadTree();
      return '';
    }
  });
}

function promptRenameTarget(targetPath, currentName, isFolder) {
  if (!state.notepadRootDirectory || !targetPath) return;
  openInputModal({
    title: isFolder ? '重命名文件夹' : '重命名笔记',
    value: currentName,
    placeholder: '输入新名称',
    confirmText: '重命名',
    onSubmit: async (value) => {
      if (mainController && samePath(state.notepadLastNotePath, targetPath)) {
        await mainController.saveNowAsync();
      }
      const raw = await bridge.notepadRenameItem(state.notepadRootDirectory, targetPath, value);
      const res = JSON.parse(raw || '{}');
      if (!res.ok) {
        if (res.reason === 'exists') return '目标名称已存在';
        return '重命名失败（不能以 .note 结尾）';
      }
      if (!isFolder && samePath(state.notepadLastNotePath, targetPath)) {
        state.notepadLastNotePath = res.path;
        saveNow();
        await mainController.loadNote(state.notepadRootDirectory, res.path);
      }
      updateMainViewVisibility();
      await refreshNotepadTree();
      return '';
    }
  });
}

async function deleteTarget(targetPath, isFolder) {
  if (!state.notepadRootDirectory || !targetPath) return;
  const raw = await bridge.notepadDeleteItem(state.notepadRootDirectory, targetPath);
  const res = JSON.parse(raw || '{}');
  if (!res.ok) return;
  if ((!isFolder && samePath(state.notepadLastNotePath, targetPath))
      || (isFolder && norm(state.notepadLastNotePath).startsWith(norm(targetPath) + '/'))) {
    state.notepadLastNotePath = '';
    saveNow();
    if (mainController) await mainController.loadNote('', '');
  }
  updateMainViewVisibility();
  await refreshNotepadTree();
}

export async function initNotepadView() {
  updateMainViewVisibility();
  await refreshNotepadTree();
  if (state.notepadRootDirectory && state.notepadLastNotePath && mainController) {
    const st = mainController.getState();
    if (!st.loaded || !samePath(st.notePath, state.notepadLastNotePath)) {
      await openNote(state.notepadLastNotePath);
    }
  }
}

export async function saveNotepadNow() {
  if (mainController) await mainController.saveNowAsync();
}

export async function onExternalNoteChange(data) {
  if (!mainController || !data || !data.notePath) return;
  const st = mainController.getState();
  if (st.rootDir && st.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
    await mainController.loadNote(st.rootDir, st.notePath);
  }
}

export function bindNotepadEvents() {
  if (!ui.notepadEditor) return;

  mainController = createNotepadController({
    editor: ui.notepadEditor,
    tail: ui.notepadTail,
    statusEl: ui.notepadStatus,
    toastEl: ui.notepadToast,
    sourceWindowId: 'main'
  });
  mainController.bind();

  window.addEventListener('blur', () => { saveNotepadNow(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveNotepadNow();
  });

  ui.notepadLinkFolderBtn?.addEventListener('click', pickWorkspaceFolder);
  ui.notepadChangeRootBtn?.addEventListener('click', pickWorkspaceFolder);
  ui.notepadNewNoteBtn?.addEventListener('click', () => promptNewNote(state.notepadRootDirectory));
  ui.notepadQuickCreateBtn?.addEventListener('click', () => promptNewNote(state.notepadRootDirectory));
  ui.notepadNewFolderBtn?.addEventListener('click', () => promptNewFolder(state.notepadRootDirectory));

  ui.notepadPopoutBtn?.addEventListener('click', async () => {
    if (!state.notepadRootDirectory || !state.notepadLastNotePath) return;
    await saveNotepadNow();
    await bridge.notepadOpenPopup(state.notepadRootDirectory, state.notepadLastNotePath);
  });

  ui.notepadCopyAllBtn?.addEventListener('click', () => {
    const { text, images } = mainController.buildAllPayload();
    if (images.length === 0 && !text) {
      mainController.showToast('笔记为空');
      return;
    }
    mainController.copyMixedPayload(text, images);
  });

  ui.notepadOpenDirBtn?.addEventListener('click', () => {
    if (!state.notepadRootDirectory) return;
    bridge.notepadOpenFolder(state.notepadRootDirectory, state.notepadLastNotePath || '').then(() => {}, () => {});
  });

  ui.notepadClearBtn?.addEventListener('click', async () => {
    await mainController.clearAll();
  });

  ui.notepadTree?.addEventListener('click', async (event) => {
    const dirBtn = event.target.closest('[data-np-folder]');
    if (dirBtn) {
      const folderPath = dirBtn.dataset.npFolder;
      const folderWrap = dirBtn.closest('.np-tree-folder');
      const childrenEl = folderWrap?.querySelector(':scope > .np-tree-children');
      const chevronEl = dirBtn.querySelector('.np-tree-chevron');
      if (!childrenEl) return;

      const key = norm(folderPath);
      if (expandedFolders.has(key)) {
        expandedFolders.delete(key);
        childrenEl.hidden = true;
        if (chevronEl && chevronEl.textContent !== '·') chevronEl.textContent = '▸';
      } else {
        expandedFolders.add(key);
        childrenEl.hidden = false;
        if (chevronEl && chevronEl.textContent !== '·') chevronEl.textContent = '▾';
        const depth = folderPath.replace(/\\/g, '/').slice(state.notepadRootDirectory.replace(/\\/g, '/').length).split('/').filter(Boolean).length;
        await loadTreeChildren(folderPath, childrenEl, depth);
      }
      return;
    }

    const noteBtn = event.target.closest('[data-np-note]');
    if (noteBtn) {
      await openNote(noteBtn.dataset.npNote);
    }
  });

  ui.notepadTree?.addEventListener('contextmenu', (event) => {
    const dirBtn = event.target.closest('[data-np-folder]');
    const noteBtn = event.target.closest('[data-np-note]');
    if (!dirBtn && !noteBtn) return;
    event.preventDefault();
    event.stopPropagation();

    const isFolder = !!dirBtn;
    const targetPath = isFolder ? dirBtn.dataset.npFolder : noteBtn.dataset.npNote;
    const nameEl = (dirBtn || noteBtn).querySelector('.np-tree-name');
    treeMenuTarget = {
      path: targetPath,
      name: nameEl ? nameEl.textContent : '',
      isFolder
    };

    if (ui.npMenuPopout) ui.npMenuPopout.hidden = isFolder;
    if (ui.npMenuNewNote) ui.npMenuNewNote.hidden = !isFolder;
    if (ui.npMenuNewFolder) ui.npMenuNewFolder.hidden = !isFolder;

    ui.notepadTreeMenu.hidden = false;
    const rect = ui.notepadTreeMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
    ui.notepadTreeMenu.style.left = left + 'px';
    ui.notepadTreeMenu.style.top = top + 'px';
  });

  ui.npMenuPopout?.addEventListener('click', async () => {
    const t = treeMenuTarget;
    hideNotepadTreeMenu();
    if (!t || t.isFolder) return;
    await saveNotepadNow();
    await bridge.notepadOpenPopup(state.notepadRootDirectory, t.path);
  });

  ui.npMenuNewNote?.addEventListener('click', () => {
    const t = treeMenuTarget;
    hideNotepadTreeMenu();
    if (t && t.isFolder) promptNewNote(t.path);
  });

  ui.npMenuNewFolder?.addEventListener('click', () => {
    const t = treeMenuTarget;
    hideNotepadTreeMenu();
    if (t && t.isFolder) promptNewFolder(t.path);
  });

  ui.npMenuRename?.addEventListener('click', () => {
    const t = treeMenuTarget;
    hideNotepadTreeMenu();
    if (t) promptRenameTarget(t.path, t.name, t.isFolder);
  });

  ui.npMenuDelete?.addEventListener('click', async () => {
    const t = treeMenuTarget;
    hideNotepadTreeMenu();
    if (t) await deleteTarget(t.path, t.isFolder);
  });

  ui.viewNotepad?.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  ui.viewNotepad?.addEventListener('drop', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!state.notepadRootDirectory || !state.notepadLastNotePath) return;
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    for (const file of files) {
      if (!file.type || !file.type.startsWith('image/')) continue;
      try {
        const dataUrl = await readBlobAsDataUrl(file);
        const raw = await bridge.notepadSaveImageData(state.notepadRootDirectory, state.notepadLastNotePath, dataUrl);
        const res = JSON.parse(raw || '{}');
        if (res.ok && res.file && res.path) {
          mainController.insertImageBlockAtCaret(res.file, res.path);
        }
      } catch {
        // Skip unreadable files.
      }
    }
  });
}
