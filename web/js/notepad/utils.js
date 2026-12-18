export const SAVE_DEBOUNCE_MS = 650;
export const SAVE_MAX_WAIT_MS = 2500;
export const CODE_INDENT = '    ';
export const CODE_PAIRS = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
export const CODE_BRACKET_CLOSERS = new Set([')', ']', '}']);
export const CODE_OPEN_REGEX = /^(\t*)```([^\s`]*)\s*$/;
export const CODE_CLOSE_REGEX = /^\t*```\s*$/;

export function serializeCodeFence(code, tabLevel = 0, lang = '') {
  const tabs = Math.max(0, Number(tabLevel) || 0);
  const prefix = '\t'.repeat(tabs);
  const clean = cleanText(code);
  const header = prefix + '```' + (lang ? String(lang).trim() : '');
  const footer = prefix + '```';
  if (clean === '') return header + '\n' + footer;
  const body = clean.split('\n').map((line) => (line ? prefix + line : prefix));
  return [header, ...body, footer].join('\n');
}

export function stripLeadingTabs(line, maxTabs) {
  if (!maxTabs || maxTabs <= 0) return line;
  let i = 0;
  while (i < maxTabs && i < line.length && line[i] === '\t') i++;
  return line.slice(i);
}

export function cleanText(text) {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');
}

export function formatTime(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function readBlobAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(blob);
  });
}

export function extractBlockText(el) {
  if (!el) return '';
  if (el.dataset && el.dataset.type === 'math') {
    const tex = el.dataset.tex ?? '';
    return `$$\n${tex}\n$$`;
  }
  if (el.dataset && el.dataset.type === 'code') {
    const input = el.querySelector('.np-code-input');
    const code = input ? input.value : (el.dataset.code ?? '');
    return serializeCodeFence(code, Number(el.dataset.tabLevel) || 0, el.dataset.lang || '');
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

export function splitInlineMath(text) {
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

export function renderInlineMathInto(block) {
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

export function expandInlineMathIn(block) {
  if (!block || block.dataset.type !== 'text') return false;
  if (!block.querySelector('.np-math-inline')) return false;
  const raw = extractBlockText(block);
  block.textContent = raw;
  if (!raw) block.appendChild(document.createElement('br'));
  return true;
}


export function normPath(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
