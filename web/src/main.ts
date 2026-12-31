import { loadStrings, applyI18n, t } from './i18n.js';
import { iconSvg } from './icons.js';
import { bindContextMenu, bindModalStack, hasOpenModal, hideContextMenu } from './modal.js';
import {
  bridge, ui, audio, screen, state, hooks, isNotepadWindow, initialWindowNote,
  currentTrack, pageView, samePath, esc, saveNow, scheduleSave, applySettings, markSettingsReady, applyVolume
} from './state.js';
import {
  loadLyricsUiConfig, updateActiveLyric, dismissWordCard,
  refreshDictPanelI18n,
  prepareDictionaries, onDictionariesChanged, prepareVoices, bindLyricsEvents,
  renderLyrics, renderSubtitleReader, applyBottomBarHidden, applyVideoReadingClarity, updateBottomLyrics,
  saveReaderScrollState, stopSentenceRepeat, updateSentenceRepeat, updateLyricsDebugClock,
  isSentenceRepeatActive, stepSentenceRepeat, syncSentenceRepeatUi
} from './lyrics.js';
import {
  openDirectory, openImageList, openPicturesHome, saveCurrentPictureContext, clearImageListState, goParent, closeLightbox, openCoverLightbox, updateFolderArrows,
  stepLightboxZoom, resetLightboxToDefault,
  moveSelection, activateSelection, stepLightbox, imagePositions,
  hideImageMenu, isDraggingPicture,
  loadTags, bindPictureEvents, renderPictures
} from './pictures.js';
import {
  resetSongsBrowse, resetVideosBrowse, renderSongs, renderVideos,
  renderTransport, renderStage, placeScreen, exitSubtitleReading, positionCueLine,
  updateTimeLabel, updateCue, go, togglePlay, seekBy, playStandaloneMedia, rememberAudio, rememberVideo, restoreLastMedia,
  openPlaylist, openVideoPlaylist,
  importFolders, importVideoFolders, importImageFolders, importAutoFolders, hideMediaMenu, hideSubMenu, hideNowMenu, hideVideoMiniPlaylist, bindMediaEvents
} from './media.js';
import {
  initNotepadView, saveNotepadNow, onExternalNoteChange, onExternalTreeChange,
  bindNotepadEvents, updateMainViewVisibility, refreshNotepadTree,
  handleNoteTabAction, promptNewNoteInCurrentFolder
} from './notepad.js';
import { ensureNoteTab, isAlbumTabPath, makeListTabPath, parseListTabPath, resolveCanonicalTabPath, syncNoteTabs } from './notepad/tabs.js';
import type { NoteTabActionData } from './notepad/tabs.js';
import {
  bindSettingsEvents, openSettings, refreshSettingsI18n
} from './settings.js';
import { loadAndApplyThemes, applyThemeObject } from './theme.js';
import { loadKeybindings, matchesKeybinding } from './keybindings.js';
import { bindPaletteEvents, openPalette } from './palette.js';
import {
  bindKeybindingsPanelEvents,
  openKeybindingsPanel,
  refreshKeybindingsPanelI18n
} from './keybindings-panel.js';
import {
  bindContextMenusPanelEvents,
  refreshContextMenusPanelI18n
} from './context-menus-panel.js';
import {
  bindThemePanelEvents,
  refreshThemePanel
} from './theme-panel.js';
import type { TagItem, ThemeDefinition } from './types/bridge.js';
import type { AppHooks, BrowseKind, ViewKind } from './types/state.js';

type TagWithCount = TagItem & { count?: number };

type MainAppHooks = Omit<AppHooks, 'openCoverLightbox'> & {
  openCoverLightbox: (path: string) => void;
};

type MainViewerWindow = Window & {
  __viewerDropZone?: boolean;
  __viewerDropKind?: string;
  __viewerReordering?: boolean;
  __viewerNotepadDragging?: boolean;
};

interface WebView2WithObjects {
  postMessageWithAdditionalObjects?: (message: string, additionalObjects: FileList) => void;
}

interface HostMessageData extends NoteTabActionData {
  side?: string;
  hidden?: boolean;
  theme?: ThemeDefinition;
  notePath?: string;
  sourceWindowId?: string;
  kind?: string;
  action?: string;
}

const mainHooks = hooks as MainAppHooks;
const mainWindow = window as MainViewerWindow;

let resumeStamp = 0;

function hideLegacyMenus(): void {
  hideImageMenu();
  hideMediaMenu();
  hideSubMenu();
  hideNowMenu();
  hideVideoMiniPlaylist();
}

function hideAllMenus(): void {
  hideContextMenu();
  hideLegacyMenus();
}

function renderSidebar(): void {
  const page = pageView();
  ui.navPictures.classList.toggle('active', page === 'pictures' && state.activeTagIds.length === 0 && !state.albumPath && !state.imageListPath);
  ui.navSongs.classList.toggle('active', page === 'songs');
  ui.navVideos.classList.toggle('active', page === 'videos');

  if (state.tags.length === 0) {
    ui.tagItems.innerHTML = `<p class="side-empty">${esc(t('sidebar.emptyTags'))}</p>`;
  } else {
    ui.tagItems.innerHTML = (state.tags as TagWithCount[]).map((tag) => {
      const active = page === 'pictures' && state.activeTagIds.includes(tag.id);
      const count = (tag.count ?? 0) > 0 ? '<span class="tag-count">' + tag.count + '</span>' : '';
      return '<div class="side-row tag-row"><button type="button" class="side-open tag-btn' + (active ? ' active' : '') + '" draggable="true" data-tag-filter="' + esc(tag.id) + '" title="' + esc(tag.name) + '"><span class="tag-name">' + esc(tag.name) + '</span>' + count + '</button><button type="button" class="icon-x" data-tag-rename="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.renameTagAria')) + '" title="' + esc(t('sidebar.rename')) + '">✎</button><button type="button" class="icon-x" data-tag-delete="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.deleteTagAria')) + '" title="' + esc(t('sidebar.deleteTagAria')) + '">×</button></div>';
    }).join('');
  }

  if (state.mediaPlaylists.length === 0) {
    ui.playlistItems.innerHTML = `<p class="side-empty">${esc(t('sidebar.emptyPlaylists'))}</p>`;
  } else {
    const noteIcon = iconSvg('music-note', { className: 'pl-kind' });
    const filmIcon = iconSvg('video-film', { className: 'pl-kind' });
    const browseIcon = iconSvg('folder-outline', { className: 'pl-kind' });
    ui.playlistItems.innerHTML = state.mediaPlaylists.map((list, index) => {
      const video = list.kind === 'video';
      const image = list.kind === 'image';
      const active = video
        ? page === 'videos' && samePath(state.videoOpenFolder, list.folderPath)
        : (image
            ? page === 'pictures' && samePath(state.imageListPath, list.folderPath)
            : page === 'songs' && samePath(state.openFolder, list.folderPath));
      const icon = video ? filmIcon : (image ? browseIcon : noteIcon);
      const grip = '<button type="button" class="pl-grip" draggable="true" data-pl-grip="' + index + '" aria-label="' + esc(t('sidebar.dragReorder')) + '" title="' + esc(t('sidebar.dragReorder')) + '">' + iconSvg('grip', { width: 10, height: 14 }) + '</button>';
      return '<div class="side-row pl-row' + (active ? ' active' : '') + '" data-pl-index="' + index + '">' + grip + icon + '<button type="button" class="side-open' + (active ? ' active' : '') + '" data-playlist="' + index + '" title="' + esc(list.folderPath) + '">' + esc(list.name) + '</button><button type="button" class="icon-x" data-remove="' + index + '" aria-label="' + esc(t('sidebar.remove')) + '" title="' + esc(t('sidebar.removeTitle')) + '">×</button></div>';
    }).join('');
  }

  if (ui.notepadTreeSection) ui.notepadTreeSection.hidden = false;
  hooks.markActiveAlbumInTree();
}

function showView(view: ViewKind): void {
  if (state.view === 'notepad' && view !== 'notepad') {
    void saveNotepadNow();
  }
  if (state.view === 'lyrics' && view !== 'lyrics') {
    saveReaderScrollState();
    stopSentenceRepeat();
  }
  if (state.view === 'pictures' && view !== 'pictures' && view !== 'lyrics') {
    saveCurrentPictureContext();
  }
  hideAllMenus();
  if ((view === 'songs' || view === 'videos' || view === 'notepad') && state.lightboxMode !== 'cover') closeLightbox({ preserveContext: true });
  if (view === 'pictures' || view === 'songs' || view === 'videos' || view === 'notepad') {
    state.browse = view as BrowseKind;
  }
  state.view = view;
  ui.viewPictures.hidden = view !== 'pictures';
  ui.viewSongs.hidden = view !== 'songs';
  ui.viewVideos.hidden = view !== 'videos';
  ui.viewNotepad.hidden = view !== 'notepad';
  ui.viewLyrics.hidden = view !== 'lyrics';
  ui.viewLyrics.classList.toggle('over-image', view === 'lyrics' && state.lightbox && state.lightboxMode === 'gallery' && state.queue.kind !== 'video');
  if (view === 'lyrics' && state.lightbox && state.lightboxMode === 'gallery') ui.viewLyrics.classList.remove('solid');
  ui.app.classList.toggle('lyrics-open', view === 'lyrics');
  ui.app.classList.toggle('video-stage-open', view === 'lyrics' && state.queue.kind === 'video');
  document.body.classList.toggle('has-lyrics-note-open', view === 'lyrics' && ui.viewLyrics.classList.contains('has-lyrics-note-open'));
  renderSidebar();
  hooks.syncNoteTabs();
  if (view === 'lyrics') renderStage();
  else {
    placeScreen();
    renderTransport();
    if (view === 'videos') renderVideos();
  }
  updateBottomLyrics(true);
  updateFolderArrows();
}

function toggleStage(): void {
  showView(state.view === 'lyrics' ? state.browse : 'lyrics');
}

function dropZoneFrom(event: DragEvent): Element | null {
  const under = document.elementFromPoint(event.clientX, event.clientY);
  const el = under instanceof Element ? under : (event.target instanceof Element ? event.target : null);
  return el ? el.closest('#bottomBar, #navPictures, #navVideos, #navSongs, #viewVideos, #viewSongs, #playlistList') : null;
}

function dropKind(zone: Element | null): string {
  if (!zone) return '';
  if (zone.id === 'bottomBar') return 'media-file';
  if (zone.id === 'navPictures') return 'pictures';
  if (zone.id === 'navVideos' || zone.id === 'viewVideos') return 'videos';
  if (zone.id === 'navSongs' || zone.id === 'viewSongs') return 'songs';
  if (zone.id === 'playlistList') return 'auto';
  return '';
}

function bindDrop(): void {
  let current: Element | null = null;
  const mark = (zone: Element | null): void => {
    if (current === zone) return;
    if (current) current.classList.remove('dragover');
    current = zone;
    if (current) current.classList.add('dragover');
    const kind = dropKind(current);
    mainWindow.__viewerDropZone = !!current;
    mainWindow.__viewerDropKind = kind;
    if (kind) window.__viewerPendingKind = kind;
  };

  document.addEventListener('dragenter', (event) => {
    if (mainWindow.__viewerReordering || mainWindow.__viewerNotepadDragging) return;
    event.preventDefault();
    mark(dropZoneFrom(event));
  });
  document.addEventListener('dragover', (event) => {
    if (isDraggingPicture() || mainWindow.__viewerReordering || mainWindow.__viewerNotepadDragging) return;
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
    if (isDraggingPicture() || mainWindow.__viewerReordering || mainWindow.__viewerNotepadDragging) return;
    const zone = dropZoneFrom(event);
    const kind = dropKind(zone);
    const files = event.dataTransfer ? event.dataTransfer.files : null;
    window.__viewerPendingKind = kind;
    mark(null);
    if (!kind) {
      event.preventDefault();
      return;
    }
    if (!files || files.length === 0) return;
    try {
      const wv = window.chrome?.webview as WebView2WithObjects | undefined;
      if (wv?.postMessageWithAdditionalObjects) {
        wv.postMessageWithAdditionalObjects(JSON.stringify({ type: 'importFolders', kind }), files);
        event.preventDefault();
      }
    } catch {
      // Leave the drop to the host so a folder path can still be read.
    }
  });
}

function bindGlobalEvents(): void {
  ui.navPictures.addEventListener('click', async () => {
    if (!state.dir || state.activeTagIds.length > 0 || state.albumPath || state.imageListPath) {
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

  document.addEventListener('pointerdown', (event) => {
    const target = event.target;
    if (!ui.imageMenu.hidden && (!(target instanceof Node) || !ui.imageMenu.contains(target))) hideImageMenu();
    if (!ui.mediaMenu.hidden && (!(target instanceof Node) || !ui.mediaMenu.contains(target))) hideMediaMenu();
    if (!ui.nowMenu.hidden && (!(target instanceof Node) || !ui.nowMenu.contains(target))) hideNowMenu();
    if (!ui.subMenu.hidden && (!(target instanceof Node) || (!ui.subMenu.contains(target) && target !== ui.subBtn))) hideSubMenu();
    if (ui.videoMiniPlaylist && !ui.videoMiniPlaylist.hidden && (!(target instanceof Node) || (!ui.videoMiniPlaylist.contains(target) && !ui.bottomLyricsText?.contains(target)))) {
      hideVideoMiniPlaylist();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (hasOpenModal()) return;
    if (matchesKeybinding(event, 'scrollUp') || matchesKeybinding(event, 'scrollDown')) {
      const dir = matchesKeybinding(event, 'scrollUp') ? -1 : 1;
      let scroller: HTMLElement | null = null;
      if (state.lightbox && ui.lightboxNoteScroll && !ui.lightboxNotePane?.hidden) scroller = ui.lightboxNoteScroll;
      else if (state.view === 'notepad') {
        const activeInRight = !ui.notepadSecondaryPane?.hidden
          && (ui.notepadSecondaryPane?.contains(document.activeElement)
            || ui.notepadSecondaryPane?.matches(':hover'));
        scroller = activeInRight ? ui.notepadScrollRight : ui.notepadScroll;
      }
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
    if (hasOpenModal()) return;
    if (matchesKeybinding(event, 'commandPalette')) {
      event.preventDefault();
      void openPalette('commands');
      return;
    }
    if (matchesKeybinding(event, 'quickOpen')) {
      event.preventDefault();
      void openPalette('notes');
      return;
    }
    if (matchesKeybinding(event, 'openKeybindings')) {
      event.preventDefault();
      openKeybindingsPanel();
      return;
    }
    if (
      state.view === 'notepad'
      && state.notepadRootDirectory
      && state.notepadLastNotePath
      && matchesKeybinding(event, 'notepadNewNote')
    ) {
      event.preventDefault();
      promptNewNoteInCurrentFolder();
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
      if (!ui.imageMenu.hidden || !ui.mediaMenu.hidden || !ui.subMenu.hidden || !ui.nowMenu.hidden || (ui.videoMiniPlaylist && !ui.videoMiniPlaylist.hidden)) {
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
    if (state.lightbox) {
      const inNotePane = ui.lightboxNotePane && event.target instanceof Node && ui.lightboxNotePane.contains(event.target);
      if (!inNotePane) {
        if (matchesKeybinding(event, 'lightboxZoomIn')) {
          event.preventDefault();
          stepLightboxZoom(1);
          return;
        }
        if (matchesKeybinding(event, 'lightboxZoomOut')) {
          event.preventDefault();
          stepLightboxZoom(-1);
          return;
        }
        if (matchesKeybinding(event, 'lightboxZoomReset')) {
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
    if (state.view === 'lyrics' && isSentenceRepeatActive()) {
      if (matchesKeybinding(event, 'repeatPrev')) {
        event.preventDefault();
        stepSentenceRepeat(-1);
        return;
      }
      if (matchesKeybinding(event, 'repeatNext')) {
        event.preventDefault();
        stepSentenceRepeat(1);
        return;
      }
    }
    if (state.view === 'lyrics' && currentTrack()) {
      if (matchesKeybinding(event, 'seekBackward')) {
        event.preventDefault();
        seekBy(-5);
        return;
      }
      if (matchesKeybinding(event, 'seekForward')) {
        event.preventDefault();
        seekBy(5);
        return;
      }
    }
    if (matchesKeybinding(event, 'playPause') && state.view === 'lyrics' && currentTrack()) {
      event.preventDefault();
      if (document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('lyric-word')) {
        document.activeElement.blur();
      }
      if (!event.repeat) togglePlay();
      return;
    }
    if (state.view !== 'pictures') return;
    if (matchesKeybinding(event, 'picturesParent')) {
      event.preventDefault();
      if (state.lightbox) closeLightbox();
      void goParent();
      return;
    }
    if (state.lightbox && (matchesKeybinding(event, 'lightboxPrev') || matchesKeybinding(event, 'lightboxNext'))) {
      event.preventDefault();
      void stepLightbox(matchesKeybinding(event, 'lightboxPrev') ? -1 : 1);
      return;
    }
    if (state.lightbox) return;
    if (imagePositions().length === 0 && state.entries.length === 0 && (matchesKeybinding(event, 'lightboxPrev') || matchesKeybinding(event, 'lightboxNext'))) {
      event.preventDefault();
      void stepLightbox(matchesKeybinding(event, 'lightboxPrev') ? -1 : 1);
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
    void saveNow();
    void saveNotepadNow();
  });
  window.chrome?.webview?.addEventListener('message', async (event) => {
    const data = event.data as HostMessageData | null | undefined;
    if (!data) return;
    if (data.type === 'openSettings') {
      void openSettings();
      return;
    }
    if (data.type === 'taskbarMediaAction') {
      if (data.action === 'prev') go(-1);
      else if (data.action === 'next') go(1);
      else if (data.action === 'togglePlay') togglePlay();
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
      refreshThemePanel();
      return;
    }
    if (data.type === 'languageChanged') {
      await loadStrings();
      applyI18n();
      renderSidebar();
      renderTransport();
      applyVolume();
      applyBottomBarHidden();
      applyVideoReadingClarity();
      syncSentenceRepeatUi();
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
      void prepareVoices();
      refreshSettingsI18n();
      refreshKeybindingsPanelI18n();
      refreshContextMenusPanelI18n();
      refreshThemePanel();
      refreshDictPanelI18n();
      updateBottomLyrics(true);
      return;
    }
    if (data.type === 'dictionariesChanged') {
      onDictionariesChanged();
      return;
    }
    if (data.type === 'notepadExternalChange') {
      void onExternalNoteChange(data);
      return;
    }
    if (data.type === 'notepadTreeChanged') {
      void onExternalTreeChange();
      return;
    }
    if (
      data.type === 'noteTabSelect'
      || data.type === 'noteTabClose'
      || data.type === 'noteTabCloseBatch'
      || data.type === 'noteTabCloseOthers'
      || data.type === 'noteTabCloseAll'
      || data.type === 'noteTabReorder'
      || data.type === 'noteTabDetach'
      || data.type === 'noteTabAttach'
      || data.type === 'noteTabReveal'
    ) {
      await handleNoteTabAction(data);
      return;
    }
    if (data.type === 'mediaFileDropped' && typeof data.path === 'string' && data.path) {
      window.__viewerPendingKind = '';
      const mediaKind = data.kind === 'video' ? 'video' : 'audio';
      playStandaloneMedia(mediaKind, data.path);
      return;
    }
    if (data.type !== 'foldersDropped' || !Array.isArray(data.paths) || data.paths.length === 0) return;
    const kind = data.kind === 'videos' || data.kind === 'songs' || data.kind === 'pictures' ? data.kind : (window.__viewerPendingKind || '');
    window.__viewerPendingKind = '';
    if (kind === 'videos') void importVideoFolders(data.paths);
    else if (kind === 'songs') void importFolders(data.paths);
    else if (kind === 'pictures') void importImageFolders(data.paths);
    else if (kind === 'auto') void importAutoFolders(data.paths);
  });
}

function tick(): void {
  updateTimeLabel(false);
  updateSentenceRepeat();
  updateActiveLyric(false);
  updateBottomLyrics(false);
  updateLyricsDebugClock();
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

function bindSidebarSplitter(): void {
  const splitter = ui.sidebarSplitter;
  if (!splitter) return;
  let dragging = false;
  let startX = 0;
  let startW = 220;

  const applyWidth = (width: number): void => {
    const maxW = Math.max(160, Math.min(520, Math.round(window.innerWidth * 0.5)));
    const clamped = Math.round(Math.max(160, Math.min(maxW, width)));
    state.sidebarWidth = clamped;
    document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`);
  };

  splitter.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || state.sidebarHidden) return;
    event.preventDefault();
    const sidebar = splitter.previousElementSibling as HTMLElement | null;
    startW = sidebar ? sidebar.getBoundingClientRect().width : state.sidebarWidth;
    startX = event.clientX;
    dragging = true;
    splitter.classList.add('dragging');
    document.body.classList.add('is-col-resizing');
    splitter.setPointerCapture(event.pointerId);
  });

  splitter.addEventListener('pointermove', (event) => {
    if (!dragging) return;
    const dx = event.clientX - startX;
    const nextW = state.sidebarSide === 'right' ? startW - dx : startW + dx;
    applyWidth(nextW);
  });

  const endDrag = (): void => {
    if (!dragging) return;
    dragging = false;
    splitter.classList.remove('dragging');
    document.body.classList.remove('is-col-resizing');
    scheduleSave();
  };

  splitter.addEventListener('pointerup', endDrag);
  splitter.addEventListener('pointercancel', endDrag);
  splitter.addEventListener('dblclick', () => {
    applyWidth(220);
    scheduleSave();
  });
}

async function init(): Promise<void> {
  await Promise.all([loadStrings(), loadAndApplyThemes(), loadKeybindings()]);
  applyI18n();

  hooks.renderSidebar = renderSidebar;
  hooks.showView = showView;
  hooks.openImageList = openImageList;
  hooks.ensureListTab = (kind, folderPath) => {
    if (!folderPath) return;
    if (ensureNoteTab(makeListTabPath(kind, folderPath))) {
      void saveNow();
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
  hooks.playStandaloneMedia = playStandaloneMedia;
  hooks.hideAllMenus = hideAllMenus;
  hooks.toggleStage = toggleStage;
  hooks.togglePlay = togglePlay;
  mainHooks.openCoverLightbox = openCoverLightbox;
  hooks.exitSubtitleReading = exitSubtitleReading;
  hooks.positionCueLine = positionCueLine;
  window.__viewerOpenSettings = openSettings;
  bindModalStack();
  bindContextMenu(hideLegacyMenus);
  bindSidebarSplitter();

  if (isNotepadWindow) {
    ui.app?.classList.add('notepad-window-mode');
    bindGlobalEvents();
    bindPictureEvents();
    bindNotepadEvents();
    bindPaletteEvents();
    bindKeybindingsPanelEvents();
    bindContextMenusPanelEvents();
    bindThemePanelEvents();

    let settings: Record<string, unknown> | null = null;
    try {
      const rawSettings: unknown = await bridge.loadSettings();
      if (typeof rawSettings === 'string' && rawSettings) settings = JSON.parse(rawSettings) as Record<string, unknown>;
      else if (rawSettings && typeof rawSettings === 'object') settings = rawSettings as Record<string, unknown>;
    } catch {
      settings = null;
    }
    if (settings && typeof settings === 'object') {
      applySettings(settings);
    }
    markSettingsReady();
    renderSidebar();
    const isInitialAlbum = !!(initialWindowNote && /\.photo-album$/i.test(initialWindowNote));
    if (!isInitialAlbum) {
      showView('notepad');
    }
    await initNotepadView();
    if (isInitialAlbum && initialWindowNote) {
      await hooks.openAlbumByPath?.(initialWindowNote);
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
  bindKeybindingsPanelEvents();
  bindContextMenusPanelEvents();
  bindThemePanelEvents();

  let settings: Record<string, unknown> | null = null;
  try {
    const [rawSettings] = await Promise.all([
      bridge.loadSettings(),
      loadLyricsUiConfig(),
      loadTags()
    ]);
    const raw: unknown = rawSettings;
    if (typeof raw === 'string' && raw) settings = JSON.parse(raw) as Record<string, unknown>;
    else if (raw && typeof raw === 'object') settings = raw as Record<string, unknown>;
  } catch {
    settings = null;
  }
  if (settings && typeof settings === 'object') {
    applySettings(settings);
  }
  const savedActiveTab = state.lastActiveTab;
  applyBottomBarHidden();
  applyVideoReadingClarity();
  markSettingsReady();
  renderSidebar();

  const hasSavedTabCandidate = !!savedActiveTab;
  await initNotepadView({ skipAutoOpen: hasSavedTabCandidate });
  prepareDictionaries();
  void prepareVoices();
  renderTransport();

  const canonicalSavedTab = savedActiveTab ? resolveCanonicalTabPath(savedActiveTab) : '';
  const canRestoreSavedTab = !!(
    canonicalSavedTab
    && state.notepadOpenTabs.some((p) => samePath(p, canonicalSavedTab) || samePath(p, savedActiveTab))
  );

  if (canRestoreSavedTab) {
    const listInfo = parseListTabPath(canonicalSavedTab);
    if (listInfo) {
      await Promise.all([
        hooks.openListTab?.(listInfo.kind, listInfo.folderPath),
        restoreLastMedia()
      ]);
    } else if (isAlbumTabPath(canonicalSavedTab)) {
      await Promise.all([
        hooks.openAlbumByPath?.(canonicalSavedTab),
        restoreLastMedia()
      ]);
    } else {
      await Promise.all([
        hooks.openNoteByPath?.(canonicalSavedTab),
        restoreLastMedia()
      ]);
    }
  } else {
    showView('pictures');
    const start = state.lastPictureDirectory || await bridge.getPicturesFolder();
    await Promise.all([
      openDirectory(start, { record: true, fallback: true }),
      restoreLastMedia()
    ]);
  }
  requestAnimationFrame(tick);
}

init().catch(() => {
  ui.pictureStatus.hidden = false;
  ui.pictureStatus.textContent = t('app.startupError');
});
