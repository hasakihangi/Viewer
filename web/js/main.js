import {
  bridge, ui, audio, screen, state, hooks,
  currentTrack, pageView, samePath, baseName, esc, saveNow, applySettings, markSettingsReady
} from './state.js';
import {
  loadLyricsUiConfig, updateActiveLyric, hideCopyMenu, hideDictMenu, dismissWordCard,
  prepareDictionaries, onDictionariesChanged, prepareVoices, bindLyricsEvents
} from './lyrics.js';
import {
  openDirectory, goParent, closeLightbox, openCoverLightbox, updateFolderArrows,
  moveSelection, activateSelection, stepLightbox, imagePositions,
  hideImageMenu, isDraggingPicture, isModalOpen, closeInputModal,
  loadTags, clearTagFilter, bindPictureEvents
} from './pictures.js';
import {
  resetSongsBrowse, resetVideosBrowse, renderSongs, renderVideos,
  renderTransport, renderStage, placeScreen, exitSubtitleReading, positionCueLine,
  updateTimeLabel, updateCue, togglePlay, rememberAudio, rememberVideo, restoreLastMedia,
  importFolders, importVideoFolders, importAutoFolders, hideMediaMenu, hideSubMenu, hideNowMenu, bindMediaEvents
} from './media.js';
import {
  initNotepadView, saveNotepadNow, onExternalNoteChange, hideNotepadTreeMenu, bindNotepadEvents
} from './notepad.js';

let resumeStamp = 0;

function hideAllMenus() {
  hideImageMenu();
  hideMediaMenu();
  hideSubMenu();
  hideCopyMenu();
  hideDictMenu();
  hideNowMenu();
  hideNotepadTreeMenu();
}

function renderSidebar() {
  const page = pageView();
  ui.navPictures.classList.toggle('active', page === 'pictures' && state.activeTagIds.length === 0);
  ui.navSongs.classList.toggle('active', page === 'songs');
  ui.navVideos.classList.toggle('active', page === 'videos');
  ui.navNotepad.classList.toggle('active', page === 'notepad');

  if (state.tags.length === 0) {
    ui.tagItems.innerHTML = '<p class="side-empty">点击 + 新建标签</p>';
  } else {
    ui.tagItems.innerHTML = state.tags.map((tag) => {
      const active = page === 'pictures' && state.activeTagIds.includes(tag.id);
      const count = tag.count > 0 ? '<span class="tag-count">' + tag.count + '</span>' : '';
      return '<div class="side-row tag-row"><button type="button" class="side-open tag-btn' + (active ? ' active' : '') + '" data-tag-filter="' + esc(tag.id) + '" title="' + esc(tag.name) + '"><span class="tag-name">' + esc(tag.name) + '</span>' + count + '</button><button type="button" class="icon-x" data-tag-rename="' + esc(tag.id) + '" aria-label="重命名标签" title="重命名">✎</button><button type="button" class="icon-x" data-tag-delete="' + esc(tag.id) + '" aria-label="删除标签" title="删除标签">×</button></div>';
    }).join('');
  }

  if (state.mediaPlaylists.length === 0) {
    ui.playlistItems.innerHTML = '<p class="side-empty">拖入文件夹以建立播放列表</p>';
  } else {
    const noteIcon = '<svg class="pl-kind" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8.8 2v8.2a2.45 2.45 0 1 1-1.25-2.13V2h1.25zm0 .1c1.45.45 2.55 1.35 3.25 2.5l-1.05.65c-.55-.95-1.3-1.55-2.2-1.85V2.1z"/></svg>';
    const filmIcon = '<svg class="pl-kind" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.4" y="3.3" width="13.2" height="9.4" rx="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path fill="currentColor" d="M6.7 6.15v3.7L10.6 8z"/></svg>';
    ui.playlistItems.innerHTML = state.mediaPlaylists.map((list, index) => {
      const video = list.kind === 'video';
      const active = video
        ? page === 'videos' && samePath(state.videoOpenFolder, list.folderPath)
        : page === 'songs' && samePath(state.openFolder, list.folderPath);
      const grip = '<button type="button" class="pl-grip" draggable="true" data-pl-grip="' + index + '" aria-label="拖动排序" title="拖动排序"><svg viewBox="0 0 10 16" width="10" height="14" aria-hidden="true"><circle cx="3" cy="3.5" r="1.05" fill="currentColor"/><circle cx="7" cy="3.5" r="1.05" fill="currentColor"/><circle cx="3" cy="8" r="1.05" fill="currentColor"/><circle cx="7" cy="8" r="1.05" fill="currentColor"/><circle cx="3" cy="12.5" r="1.05" fill="currentColor"/><circle cx="7" cy="12.5" r="1.05" fill="currentColor"/></svg></button>';
      return '<div class="side-row pl-row' + (active ? ' active' : '') + '" data-pl-index="' + index + '">' + grip + (video ? filmIcon : noteIcon) + '<button type="button" class="side-open' + (active ? ' active' : '') + '" data-playlist="' + index + '" title="' + esc(list.folderPath) + '">' + esc(list.name) + '</button><button type="button" class="icon-x" data-remove="' + index + '" aria-label="移除" title="只从 Viwer 移除，不删除文件">×</button></div>';
    }).join('');
  }

  if (ui.recentSection) ui.recentSection.hidden = page !== 'pictures';
  if (ui.notepadTreeSection) ui.notepadTreeSection.hidden = page !== 'notepad';

  if (state.recentFolders.length === 0) {
    ui.recentItems.innerHTML = '<p class="side-empty">暂无</p>';
  } else {
    ui.recentItems.innerHTML = state.recentFolders.map((folder, index) => {
      const active = page === 'pictures' && state.activeTagIds.length === 0 && state.dir && samePath(state.dir.path, folder);
      return '<div class="side-row"><button type="button" class="side-open' + (active ? ' active' : '') + '" data-recent="' + index + '" title="' + esc(folder) + '">' + esc(baseName(folder)) + '</button></div>';
    }).join('');
  }
}

function showView(view) {
  if (state.view === 'notepad' && view !== 'notepad') {
    saveNotepadNow();
  }
  hideAllMenus();
  if ((view === 'songs' || view === 'videos' || view === 'notepad') && state.lightboxMode !== 'cover') closeLightbox();
  if (view === 'pictures' || view === 'songs' || view === 'videos' || view === 'notepad') state.browse = view;
  state.view = view;
  ui.viewPictures.hidden = view !== 'pictures';
  ui.viewSongs.hidden = view !== 'songs';
  ui.viewVideos.hidden = view !== 'videos';
  ui.viewNotepad.hidden = view !== 'notepad';
  ui.viewLyrics.hidden = view !== 'lyrics';
  ui.viewLyrics.classList.toggle('over-image', view === 'lyrics' && state.lightbox && state.lightboxMode === 'gallery' && state.queue.kind !== 'video');
  if (view === 'lyrics' && state.lightbox && state.lightboxMode === 'gallery') ui.viewLyrics.classList.remove('solid');
  ui.app.classList.toggle('lyrics-open', view === 'lyrics');
  renderSidebar();
  if (view === 'lyrics') renderStage();
  else {
    placeScreen();
    renderTransport();
  }
  updateFolderArrows();
}

function toggleStage() {
  showView(state.view === 'lyrics' ? state.browse : 'lyrics');
}

function dropZoneFrom(event) {
  const under = document.elementFromPoint(event.clientX, event.clientY);
  const el = under instanceof Element ? under : (event.target instanceof Element ? event.target : null);
  return el ? el.closest('#navVideos, #navSongs, #viewVideos, #viewSongs, #playlistList') : null;
}

function dropKind(zone) {
  if (!zone) return '';
  if (zone.id === 'navVideos' || zone.id === 'viewVideos') return 'videos';
  if (zone.id === 'navSongs' || zone.id === 'viewSongs') return 'songs';
  if (zone.id === 'playlistList') return 'auto';
  return '';
}

function bindDrop() {
  let current = null;
  const mark = (zone) => {
    if (current === zone) return;
    if (current) current.classList.remove('dragover');
    current = zone;
    if (current) current.classList.add('dragover');
    const kind = dropKind(current);
    window.__viwerDropZone = !!current;
    window.__viwerDropKind = kind;
    if (kind) window.__viwerPendingKind = kind;
  };

  document.addEventListener('dragenter', (event) => {
    if (window.__viwerReordering) return;
    event.preventDefault();
    mark(dropZoneFrom(event));
  });
  document.addEventListener('dragover', (event) => {
    if (isDraggingPicture() || window.__viwerReordering) return;
    const zone = dropZoneFrom(event);
    mark(zone);
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = zone ? 'copy' : 'none';
  });
  document.addEventListener('dragleave', (event) => {
    if (!event.relatedTarget) mark(null);
  });
  document.addEventListener('dragend', () => mark(null));
  document.addEventListener('drop', (event) => {
    if (isDraggingPicture() || window.__viwerReordering) return;
    const zone = dropZoneFrom(event);
    const kind = dropKind(zone);
    const files = event.dataTransfer ? event.dataTransfer.files : null;
    window.__viwerPendingKind = kind;
    mark(null);
    if (!kind) {
      event.preventDefault();
      return;
    }
    if (!files || files.length === 0) return;
    try {
      chrome.webview.postMessageWithAdditionalObjects(JSON.stringify({ type: 'importFolders', kind }), files);
      event.preventDefault();
    } catch {
      // Leave the drop to the host so a folder path can still be read.
    }
  });
}

function bindGlobalEvents() {
  ui.navPictures.addEventListener('click', () => {
    if (state.activeTagIds.length > 0) {
      clearTagFilter(true);
    }
    showView('pictures');
  });
  ui.navSongs.addEventListener('click', () => {
    resetSongsBrowse();
    showView('songs');
    renderSongs();
  });
  ui.navVideos.addEventListener('click', () => {
    resetVideosBrowse();
    showView('videos');
    renderVideos();
  });
  ui.navNotepad.addEventListener('click', () => {
    showView('notepad');
    initNotepadView();
  });
  ui.now.addEventListener('click', () => {
    if (!currentTrack()) return;
    toggleStage();
  });
  ui.recentItems.addEventListener('click', (event) => {
    const button = event.target.closest('[data-recent]');
    if (!button) return;
    const folder = state.recentFolders[Number(button.dataset.recent)];
    if (!folder) return;
    showView('pictures');
    openDirectory(folder);
  });

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (!ui.imageMenu.hidden && (!(target instanceof Node) || !ui.imageMenu.contains(target))) hideImageMenu();
    if (!ui.dictMenu.hidden && (!(target instanceof Node) || !ui.dictMenu.contains(target))) hideDictMenu();
    if (!ui.mediaMenu.hidden && (!(target instanceof Node) || !ui.mediaMenu.contains(target))) hideMediaMenu();
    if (!ui.copyMenu.hidden && (!(target instanceof Node) || !ui.copyMenu.contains(target))) hideCopyMenu();
    if (!ui.nowMenu.hidden && (!(target instanceof Node) || !ui.nowMenu.contains(target))) hideNowMenu();
    if (!ui.subMenu.hidden && (!(target instanceof Node) || (!ui.subMenu.contains(target) && target !== ui.subBtn))) hideSubMenu();
    if (ui.notepadTreeMenu && !ui.notepadTreeMenu.hidden && (!(target instanceof Node) || !ui.notepadTreeMenu.contains(target))) hideNotepadTreeMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (isModalOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeInputModal();
      }
      return;
    }
    const typing = event.target instanceof HTMLInputElement
      || event.target instanceof HTMLTextAreaElement
      || (event.target instanceof HTMLElement && event.target.isContentEditable);
    if (event.key === 'Escape') {
      if (dismissWordCard()) {
        event.preventDefault();
        return;
      }
      if (!ui.imageMenu.hidden || !ui.mediaMenu.hidden || !ui.copyMenu.hidden || !ui.dictMenu.hidden || !ui.subMenu.hidden || !ui.nowMenu.hidden) {
        event.preventDefault();
        hideAllMenus();
        return;
      }
      if (state.lightbox) {
        event.preventDefault();
        closeLightbox();
        return;
      }
    }
    if (event.code === 'KeyL' && event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey) {
      event.preventDefault();
      toggleStage();
      return;
    }
    if (typing) return;
    if (state.view === 'lyrics' && event.key === 'Tab') {
      event.preventDefault();
      return;
    }
    if (event.code === 'Space' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && state.view === 'lyrics' && currentTrack()) {
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('lyric-word')) {
        document.activeElement.blur();
      }
      if (!event.repeat) togglePlay();
      return;
    }
    if (event.key === 'Backspace' && !event.altKey && !event.ctrlKey) {
      event.preventDefault();
      if (state.view === 'pictures') {
        if (state.lightbox) closeLightbox();
        goParent();
      }
      return;
    }
    if (state.view !== 'pictures') return;
    if (event.altKey && event.key === 'ArrowUp') {
      event.preventDefault();
      if (state.lightbox) closeLightbox();
      goParent();
      return;
    }
    if (state.lightbox && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      stepLightbox(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (state.lightbox) return;
    if (imagePositions().length === 0 && state.entries.length === 0 && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      stepLightbox(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) activateSelection();
      return;
    }
    if (event.key === 'ArrowLeft') { event.preventDefault(); moveSelection(0, -1); }
    else if (event.key === 'ArrowRight') { event.preventDefault(); moveSelection(0, 1); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); moveSelection(-1, 0); }
    else if (event.key === 'ArrowDown') { event.preventDefault(); moveSelection(1, 0); }
  });

  bindDrop();
  window.addEventListener('pagehide', () => {
    rememberAudio();
    rememberVideo();
    saveNow();
    saveNotepadNow();
  });
  chrome.webview.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;
    if (data.type === 'dictionariesChanged') {
      onDictionariesChanged();
      return;
    }
    if (data.type === 'notepadExternalChange') {
      onExternalNoteChange(data);
      return;
    }
    if (data.type !== 'foldersDropped' || !Array.isArray(data.paths) || data.paths.length === 0) return;
    const kind = data.kind === 'videos' || data.kind === 'songs' ? data.kind : (window.__viwerPendingKind || '');
    window.__viwerPendingKind = '';
    if (kind === 'videos') importVideoFolders(data.paths);
    else if (kind === 'songs') importFolders(data.paths);
    else if (kind === 'auto') importAutoFolders(data.paths);
  });
}

function tick() {
  updateTimeLabel(false);
  updateActiveLyric(false);
  updateCue();
  const now = performance.now();
  if (now - resumeStamp > 5000) {
    if (state.queue.kind === 'video' && state.videoArmed && !screen.paused) {
      resumeStamp = now;
      rememberVideo();
    } else if (state.queue.kind === 'audio' && state.audioArmed && !audio.paused) {
      resumeStamp = now;
      rememberAudio();
    }
  }
  requestAnimationFrame(tick);
}

async function init() {
  hooks.renderSidebar = renderSidebar;
  hooks.showView = showView;
  hooks.hideAllMenus = hideAllMenus;
  hooks.toggleStage = toggleStage;
  hooks.openCoverLightbox = openCoverLightbox;
  hooks.exitSubtitleReading = exitSubtitleReading;
  hooks.positionCueLine = positionCueLine;

  bindGlobalEvents();
  bindPictureEvents();
  bindMediaEvents();
  bindLyricsEvents();
  bindNotepadEvents();

  let settings = null;
  try {
    const [rawSettings] = await Promise.all([
      bridge.loadSettings(),
      loadLyricsUiConfig(),
      loadTags()
    ]);
    if (typeof rawSettings === 'string' && rawSettings) settings = JSON.parse(rawSettings);
    else if (rawSettings && typeof rawSettings === 'object') settings = rawSettings;
  } catch {
    settings = null;
  }
  if (settings && typeof settings === 'object') {
    applySettings(settings);
    markSettingsReady();
  }
  renderSidebar();
  prepareDictionaries();
  prepareVoices();
  renderTransport();
  showView('pictures');
  const start = state.lastPictureDirectory || await bridge.getPicturesFolder();
  await Promise.all([
    openDirectory(start, { record: true, fallback: true }),
    restoreLastMedia()
  ]);
  requestAnimationFrame(tick);
}

init().catch(() => {
  ui.pictureStatus.hidden = false;
  ui.pictureStatus.textContent = '界面没有完成启动';
});
