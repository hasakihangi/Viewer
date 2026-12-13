import { bridge, samePath, baseName } from './state.js';
import { createNotepadController } from './notepad.js';

const params = new URLSearchParams(window.location.search);
const windowId = params.get('windowId') || 'popup';
const rootDir = params.get('root') || '';
const notePath = params.get('note') || '';

const titleEl = document.getElementById('popupTitle');
const statusEl = document.getElementById('popupStatus');
const topmostBtn = document.getElementById('popupTopmostBtn');
const copyAllBtn = document.getElementById('popupCopyAllBtn');
const openDirBtn = document.getElementById('popupOpenDirBtn');
const editor = document.getElementById('popupEditor');
const tail = document.getElementById('popupTail');
const toastEl = document.getElementById('popupToast');

let topmost = false;

if (titleEl && notePath) {
  titleEl.textContent = baseName(notePath).replace(/\.txt$/i, '');
}

const controller = createNotepadController({
  editor,
  tail,
  statusEl,
  toastEl,
  sourceWindowId: windowId
});

controller.bind();
controller.loadNote(rootDir, notePath);

topmostBtn?.addEventListener('click', async () => {
  topmost = !topmost;
  try {
    await bridge.notepadSetWindowTopmost(windowId, topmost);
    topmostBtn.classList.toggle('active', topmost);
    topmostBtn.textContent = topmost ? '已置顶' : '置顶';
  } catch {
    topmost = !topmost;
  }
});

copyAllBtn?.addEventListener('click', () => {
  const { text, images } = controller.buildAllPayload();
  if (images.length === 0 && !text) {
    controller.showToast('笔记为空');
    return;
  }
  controller.copyMixedPayload(text, images);
});

openDirBtn?.addEventListener('click', () => {
  if (!rootDir) return;
  bridge.notepadOpenFolder(rootDir, notePath).then(() => {}, () => {});
});

window.addEventListener('blur', () => { controller.saveNowAsync(); });
window.addEventListener('pagehide', () => { controller.saveNowAsync(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) controller.saveNowAsync();
});

chrome.webview.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== 'notepadExternalChange') return;
  const st = controller.getState();
  if (data.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
    controller.loadNote(rootDir, notePath);
  }
});
