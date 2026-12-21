import { loadStrings, applyI18n, t } from './i18n.js';
import {
  bridge, ui, audio, screen, state, hooks, isNotepadWindow, initialWindowNote,
  currentTrack, pageView, samePath, baseName, esc, saveNow, applySettings, markSettingsReady, applyVolume
} from './state.js';
import {
  loadLyricsUiConfig, updateActiveLyric, hideCopyMenu, hideDictMenu, dismissWordCard,
  prepareDictionaries, onDictionariesChanged, prepareVoices, bindLyricsEvents,
  renderLyrics, renderSubtitleReader, applyBottomBarMode, updateBottomLyrics, hideBottomMenu
} from './lyrics.js';
import {
  openDirectory, openImageList, openPicturesHome, saveCurrentPictureContext, clearImageListState, goParent, closeLightbox, openCoverLightbox, updateFolderArrows,
  stepLightboxZoom, resetLightboxToDefault,
  moveSelection, activateSelection, stepLightbox, imagePositions,
  hideImageMenu, isDraggingPicture, isModalOpen, closeInputModal,
  loadTags, clearTagFilter, bindPictureEvents, renderPictures
} from './pictures.js';
import {
  resetSongsBrowse, resetVideosBrowse, renderSongs, renderVideos,
  renderTransport, renderStage, placeScreen, exitSubtitleReading, positionCueLine,
  updateTimeLabel, updateCue, togglePlay, rememberAudio, rememberVideo, restoreLastMedia,
  openPlaylist, openVideoPlaylist,
  importFolders, importVideoFolders, importImageFolders, importAutoFolders, hideMediaMenu, hideSubMenu, hideNowMenu, bindMediaEvents
} from './media.js';
import {
  initNotepadView, saveNotepadNow, onExternalNoteChange, hideNotepadTreeMenu, bindNotepadEvents,
  updateMainViewVisibility, refreshNotepadTree, handleNoteTabAction
} from './notepad.js';
import { ensureNoteTab, makeListTabPath, syncNoteTabs } from './notepad/tabs.js';
import {
  bindSettingsEvents, openSettings, closeSettings, isSettingsOpen, isCropModalOpen, closeCropModal, refreshSettingsI18n
} from './settings.js';
import { loadAndApplyThemes, applyThemeObject } from './theme.js';
import { loadKeybindings, matchesKeybinding } from './keybindings.js';
import { bindPaletteEvents, openPalette, closePalette, isPaletteOpen } from './palette.js';

let resumeStamp = 0;

function hideAllMenus() {
  hideImageMenu();
  hideMediaMenu();
  hideSubMenu();
  hideCopyMenu();
  hideDictMenu();
  hideNowMenu();
  hideNotepadTreeMenu();
  hideBottomMenu();
}

function renderSidebar() {
  const page = pageView();
  ui.navPictures.classList.toggle('active', page === 'pictures' && state.activeTagIds.length === 0 && !state.albumPath && !state.imageListPath);
  ui.navSongs.classList.toggle('active', page === 'songs');
  ui.navVideos.classList.toggle('active', page === 'videos');

  if (state.tags.length === 0) {
    ui.tagItems.innerHTML = `<p class="side-empty">${esc(t('sidebar.emptyTags'))}</p>`;
  } else {
    ui.tagItems.innerHTML = state.tags.map((tag) => {
      const active = page === 'pictures' && state.activeTagIds.includes(tag.id);
      const count = tag.count > 0 ? '<span class="tag-count">' + tag.count + '</span>' : '';
      return '<div class="side-row tag-row"><button type="button" class="side-open tag-btn' + (active ? ' active' : '') + '" draggable="true" data-tag-filter="' + esc(tag.id) + '" title="' + esc(tag.name) + '"><span class="tag-name">' + esc(tag.name) + '</span>' + count + '</button><button type="button" class="icon-x" data-tag-rename="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.renameTagAria')) + '" title="' + esc(t('sidebar.rename')) + '">✎</button><button type="button" class="icon-x" data-tag-delete="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.deleteTagAria')) + '" title="' + esc(t('sidebar.deleteTagAria')) + '">×</button></div>';
    }).join('');
  }

  if (state.mediaPlaylists.length === 0) {
    ui.playlistItems.innerHTML = `<p class="side-empty">${esc(t('sidebar.emptyPlaylists'))}</p>`;
  } else {
    const noteIcon = '<svg class="pl-kind" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8.8 2v8.2a2.45 2.45 0 1 1-1.25-2.13V2h1.25zm0 .1c1.45.45 2.55 1.35 3.25 2.5l-1.05.65c-.55-.95-1.3-1.55-2.2-1.85V2.1z"/></svg>';
    const filmIcon = '<svg class="pl-kind" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.4" y="3.3" width="13.2" height="9.4" rx="1.7" fill="none" stroke="currentColor" stroke-width="1.3"/><path fill="currentColor" d="M6.7 6.15v3.7L10.6 8z"/></svg>';
    const imageIcon = '<svg class="pl-kind" viewBox="0 0 16 16" aria-hidden="true"><rect x="1.6" y="2.6" width="12.8" height="10.8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="5.4" cy="6.1" r="1.15" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.25" stroke-linejoin="round" d="M2.6 11.4 6 8.1l2.4 2.3 2.1-1.9 2.9 2.9"/></svg>';
    ui.playlistItems.innerHTML = state.mediaPlaylists.map((list, index) => {
      const video = list.kind === 'video';
      const image = list.kind === 'image';
      const active = video
        ? page === 'videos' && samePath(state.videoOpenFolder, list.folderPath)
        : (image
            ? page === 'pictures' && samePath(state.imageListPath, list.folderPath)
            : page === 'songs' && samePath(state.openFolder, list.folderPath));
      const icon = video ? filmIcon : (image ? imageIcon : noteIcon);
      const grip = '<button type="button" class="pl-grip" draggable="true" data-pl-grip="' + index + '" aria-label="' + esc(t('sidebar.dragReorder')) + '" title="' + esc(t('sidebar.dragReorder')) + '"><svg viewBox="0 0 10 16" width="10" height="14" aria-hidden="true"><circle cx="3" cy="3.5" r="1.05" fill="currentColor"/><circle cx="7" cy="3.5" r="1.05" fill="currentColor"/><circle cx="3" cy="8" r="1.05" fill="currentColor"/><circle cx="7" cy="8" r="1.05" fill="currentColor"/><circle cx="3" cy="12.5" r="1.05" fill="currentColor"/><circle cx="7" cy="12.5" r="1.05" fill="currentColor"/></svg></button>';
      return '<div class="side-row pl-row' + (active ? ' active' : '') + '" data-pl-index="' + index + '">' + grip + icon + '<button type="button" class="side-open' + (active ? ' active' : '') + '" data-playlist="' + index + '" title="' + esc(list.folderPath) + '">' + esc(list.name) + '</button><button type="button" class="icon-x" data-remove="' + index + '" aria-label="' + esc(t('sidebar.remove')) + '" title="' + esc(t('sidebar.removeTitle')) + '">×</button></div>';
    }).join('');
  }

  if (ui.notepadTreeSection) ui.notepadTreeSection.hidden = false;
  hooks.markActiveAlbumInTree();
}

function showView(view) {
  if (state.view === 'notepad' && view !== 'notepad') {
    saveNotepadNow();
  }
  if (state.view === 'pictures' && view !== 'pictures' && view !== 'lyrics') {
    saveCurrentPictureContext();
  }
  hideAllMenus();
  if ((view === 'songs' || view === 'videos' || view === 'notepad') && state.lightboxMode !== 'cover') closeLightbox({ preserveContext: true });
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
  document.body.classList.toggle('has-lyrics-note-open', view === 'lyrics' && ui.viewLyrics.classList.contains('has-lyrics-note-open'));
  renderSidebar();
  hooks.syncNoteTabs();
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
  return el ? el.closest('#navPictures, #navVideos, #navSongs, #viewVideos, #viewSongs, #playlistList') : null;
}

function dropKind(zone) {
  if (!zone) return '';
  if (zone.id === 'navPictures') return 'pictures';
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
    if (window.__viwerReordering || window.__viwerNotepadDragging) return;
    event.preventDefault();
    mark(dropZoneFrom(event));
  });
  document.addEventListener('dragover', (event) => {
    if (isDraggingPicture() || window.__viwerReordering || window.__viwerNotepadDragging) return;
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
    if (isDraggingPicture() || window.__viwerReordering || window.__viwerNotepadDragging) return;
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
  ui.navPictures.addEventListener('click', async () => {
    if (state.activeTagIds.length > 0 || state.albumPath || state.imageListPath) {
      await openPicturesHome();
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
  ui.now.addEventListener('click', () => {
    if (!currentTrack()) return;
    toggleStage();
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
    if (ui.bottomMenu && !ui.bottomMenu.hidden && (!(target instanceof Node) || !ui.bottomMenu.contains(target))) hideBottomMenu();
  });

  document.addEventListener('keydown', (event) => {
    if (isCropModalOpen() || isPaletteOpen() || isSettingsOpen() || isModalOpen()) return;
    if (matchesKeybinding(event, 'scrollUp') || matchesKeybinding(event, 'scrollDown')) {
      const dir = matchesKeybinding(event, 'scrollUp') ? -1 : 1;
      let scroller = null;
      if (state.lightbox && ui.lightboxNoteScroll && !ui.lightboxNotePane?.hidden) scroller = ui.lightboxNoteScroll;
      else if (state.view === 'notepad') scroller = ui.notepadScroll;
      else if (state.view === 'pictures' && !state.lightbox) scroller = ui.pictureScroll;
      else if (state.view === 'songs') scroller = ui.songsScroll;
      else if (state.view === 'videos') scroller = ui.videosScroll;
      else if (state.view === 'lyrics') scroller = ui.lyricsScroll;
      if (scroller && !scroller.hidden) {
        event.preventDefault();
        event.stopPropagation();
        scroller.scrollTop += dir * 60;
      }
    }
  }, true);

  document.addEventListener('keydown', (event) => {
    if (isCropModalOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeCropModal();
      }
      return;
    }
    if (isPaletteOpen()) {
      if (matchesKeybinding(event, 'commandPalette')) {
        event.preventDefault();
        openPalette('commands');
        return;
      }
      if (matchesKeybinding(event, 'quickOpen')) {
        event.preventDefault();
        openPalette('notes');
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        closePalette(true);
      }
      return;
    }
    if (isSettingsOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSettings();
      }
      return;
    }
    if (isModalOpen()) {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeInputModal();
      }
      return;
    }
    if (matchesKeybinding(event, 'commandPalette')) {
      event.preventDefault();
      openPalette('commands');
      return;
    }
    if (matchesKeybinding(event, 'quickOpen')) {
      event.preventDefault();
      openPalette('notes');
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
      if (!ui.imageMenu.hidden || !ui.mediaMenu.hidden || !ui.copyMenu.hidden || !ui.dictMenu.hidden || !ui.subMenu.hidden || !ui.nowMenu.hidden || (ui.bottomMenu && !ui.bottomMenu.hidden)) {
        event.preventDefault();
        hideAllMenus();
        return;
      }
      if (state.lightbox && (state.view !== 'lyrics' || state.lightboxMode === 'cover')) {
        event.preventDefault();
        closeLightbox();
        return;
      }
    }
    if (matchesKeybinding(event, 'toggleStage')) {
      event.preventDefault();
      toggleStage();
      return;
    }
    if (state.lightbox && (event.ctrlKey || event.metaKey) && !event.altKey) {
      const inNotePane = ui.lightboxNotePane && event.target instanceof Node && ui.lightboxNotePane.contains(event.target);
      if (!inNotePane) {
        if (event.key === '+' || event.key === '=' || event.code === 'NumpadAdd') {
          event.preventDefault();
          stepLightboxZoom(1);
          return;
        }
        if (event.key === '-' || event.key === '_' || event.code === 'NumpadSubtract') {
          event.preventDefault();
          stepLightboxZoom(-1);
          return;
        }
        if (event.key === '0' || event.code === 'Numpad0') {
          event.preventDefault();
          resetLightboxToDefault();
          return;
        }
      }
    }
    if (typing) return;
    if (state.view === 'lyrics' && event.key === 'Tab') {
      event.preventDefault();
      return;
    }
    if (matchesKeybinding(event, 'playPause') && state.view === 'lyrics' && currentTrack()) {
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('lyric-word')) {
        document.activeElement.blur();
      }
      if (!event.repeat) togglePlay();
      return;
    }
    if (matchesKeybinding(event, 'picturesParent')) {
      event.preventDefault();
      if (state.view === 'pictures') {
        if (state.lightbox) closeLightbox();
        goParent();
      }
      return;
    }
    if (state.view !== 'pictures') return;
    if (matchesKeybinding(event, 'picturesParentAlt')) {
      event.preventDefault();
      if (state.lightbox) closeLightbox();
      goParent();
      return;
    }
    if (state.lightbox && (matchesKeybinding(event, 'picturesPrev') || matchesKeybinding(event, 'picturesNext'))) {
      event.preventDefault();
      stepLightbox(matchesKeybinding(event, 'picturesPrev') ? -1 : 1);
      return;
    }
    if (state.lightbox) return;
    if (imagePositions().length === 0 && state.entries.length === 0 && (matchesKeybinding(event, 'picturesPrev') || matchesKeybinding(event, 'picturesNext'))) {
      event.preventDefault();
      stepLightbox(matchesKeybinding(event, 'picturesPrev') ? -1 : 1);
      return;
    }
    if (matchesKeybinding(event, 'picturesOpen')) {
      event.preventDefault();
      if (!event.repeat) activateSelection();
      return;
    }
    if (matchesKeybinding(event, 'picturesPrev')) { event.preventDefault(); moveSelection(0, -1); }
    else if (matchesKeybinding(event, 'picturesNext')) { event.preventDefault(); moveSelection(0, 1); }
    else if (matchesKeybinding(event, 'picturesUp')) { event.preventDefault(); moveSelection(-1, 0); }
    else if (matchesKeybinding(event, 'picturesDown')) { event.preventDefault(); moveSelection(1, 0); }
  });

  bindDrop();
  window.addEventListener('pagehide', () => {
    rememberAudio();
    rememberVideo();
    saveNow();
    saveNotepadNow();
  });
  chrome.webview.addEventListener('message', async (event) => {
    const data = event.data;
    if (!data) return;
    if (data.type === 'openSettings') {
      openSettings();
      return;
    }
    if (data.type === 'sidebarSideChanged') {
      state.sidebarSide = data.side === 'right' ? 'right' : 'left';
      ui.app.classList.toggle('sidebar-right', state.sidebarSide === 'right');
      return;
    }
    if (data.type === 'sidebarVisibilityChanged') {
      state.sidebarHidden = data.hidden === true;
      ui.app.classList.toggle('sidebar-hidden', state.sidebarHidden);
      return;
    }
    if (data.type === 'themeChanged' && data.theme) {
      applyThemeObject(data.theme);
      return;
    }
    if (data.type === 'languageChanged') {
      await loadStrings();
      applyI18n();
      renderSidebar();
      renderTransport();
      applyVolume();
      updateTimeLabel(true);
      renderSongs();
      renderVideos();
      renderPictures();
      updateMainViewVisibility();
      await refreshNotepadTree();
      if (state.view === 'lyrics') {
        if (state.queue.kind === 'video' && state.subtitleReading) renderSubtitleReader();
        else if (state.queue.kind !== 'video') renderLyrics();
      }
      prepareVoices();
      refreshSettingsI18n();
      updateBottomLyrics(true);
      return;
    }
    if (data.type === 'dictionariesChanged') {
      onDictionariesChanged();
      return;
    }
    if (data.type === 'notepadExternalChange') {
      onExternalNoteChange(data);
      return;
    }
    if (
      data.type === 'noteTabSelect'
      || data.type === 'noteTabClose'
      || data.type === 'noteTabCloseOthers'
      || data.type === 'noteTabCloseAll'
      || data.type === 'noteTabReorder'
      || data.type === 'noteTabDetach'
      || data.type === 'noteTabAttach'
    ) {
      await handleNoteTabAction(data);
      return;
    }
    if (data.type !== 'foldersDropped' || !Array.isArray(data.paths) || data.paths.length === 0) return;
    const kind = data.kind === 'videos' || data.kind === 'songs' || data.kind === 'pictures' ? data.kind : (window.__viwerPendingKind || '');
    window.__viwerPendingKind = '';
    if (kind === 'videos') importVideoFolders(data.paths);
    else if (kind === 'songs') importFolders(data.paths);
    else if (kind === 'pictures') importImageFolders(data.paths);
    else if (kind === 'auto') importAutoFolders(data.paths);
  });
}

function tick() {
  updateTimeLabel(false);
  updateActiveLyric(false);
  updateBottomLyrics(false);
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
  await Promise.all([loadStrings(), loadAndApplyThemes(), loadKeybindings()]);
  applyI18n();

  hooks.renderSidebar = renderSidebar;
  hooks.showView = showView;
  hooks.openImageList = openImageList;
  hooks.ensureListTab = (kind, folderPath) => {
    if (!folderPath) return;
    if (ensureNoteTab(makeListTabPath(kind, folderPath))) {
      saveNow();
    }
  };
  hooks.pruneListTab = (kind, folderPath) => {
    if (!folderPath || !Array.isArray(state.notepadOpenTabs)) return;
    const target = makeListTabPath(kind, folderPath);
    const next = state.notepadOpenTabs.filter((p) => !samePath(p, target));
    if (next.length !== state.notepadOpenTabs.length) {
      state.notepadOpenTabs = next;
      syncNoteTabs();
    }
  };
  hooks.openListTab = async (kind, folderPath) => {
    if (!folderPath) return;
    if (kind === 'video') await openVideoPlaylist(folderPath);
    else if (kind === 'image') await openImageList(folderPath);
    else await openPlaylist(folderPath);
  };
  hooks.resetSongsBrowse = () => {
    resetSongsBrowse();
    renderSongs();
  };
  hooks.resetVideosBrowse = () => {
    resetVideosBrowse();
    renderVideos();
  };
  hooks.exitImageList = async () => {
    await openPicturesHome();
  };
  hooks.clearImageListState = clearImageListState;
  hooks.hideAllMenus = hideAllMenus;
  hooks.toggleStage = toggleStage;
  hooks.openCoverLightbox = openCoverLightbox;
  hooks.exitSubtitleReading = exitSubtitleReading;
  hooks.positionCueLine = positionCueLine;
  window.__viwerOpenSettings = openSettings;

  if (isNotepadWindow) {
    ui.app?.classList.add('notepad-window-mode');
    bindGlobalEvents();
    bindPictureEvents();
    bindNotepadEvents();
    bindPaletteEvents();

    let settings = null;
    try {
      const rawSettings = await bridge.loadSettings();
      if (typeof rawSettings === 'string' && rawSettings) settings = JSON.parse(rawSettings);
      else if (rawSettings && typeof rawSettings === 'object') settings = rawSettings;
    } catch {
      settings = null;
    }
    if (settings && typeof settings === 'object') {
      applySettings(settings);
    }
    markSettingsReady();
    renderSidebar();
    await initNotepadView();
    if (initialWindowNote && /\.photo-album$/i.test(initialWindowNote)) {
      await hooks.openAlbumByPath?.(initialWindowNote);
    } else if (initialWindowNote) {
      showView('notepad');
    } else {
      showView('notepad');
    }
    return;
  }

  bindGlobalEvents();
  bindPictureEvents();
  bindMediaEvents();
  bindLyricsEvents();
  bindNotepadEvents();
  bindSettingsEvents();
  bindPaletteEvents();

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
  }
  applyBottomBarMode();
  markSettingsReady();
  renderSidebar();
  initNotepadView();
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
  ui.pictureStatus.textContent = t('app.startupError');
});
