import { iconSvg } from '../icons.js';
import { samePath, esc, formatDuration } from '../state.js';
import type { MediaTrackMeta } from '../types/bridge.js';

export type IndexedMediaTrack = MediaTrackMeta & { _treeIndex?: number };

export interface MediaTreeNode {
  name: string;
  relPath: string;
  folders: Map<string, MediaTreeNode>;
  tracks: IndexedMediaTrack[];
  totalCount: number;
}

export interface MediaTreeResult {
  root: MediaTreeNode;
  orderedTracks: IndexedMediaTrack[];
}

const MEDIA_TREE_CHEVRON_SVG = iconSvg('chevron-down-sm', { size: 12, className: 'media-tree-chevron' });

export function naturalCompare(a: string | null | undefined, b: string | null | undefined): number {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

export function buildMediaTree(tracks: IndexedMediaTrack[]): MediaTreeResult | null {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  if (!tracks.some((tr) => tr && tr.relativeDir)) return null;

  const root: MediaTreeNode = { name: '', relPath: '', folders: new Map(), tracks: [], totalCount: 0 };
  for (const track of tracks) {
    const dir = String(track.relativeDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    let node = root;
    if (dir) {
      let acc = '';
      for (const seg of dir.split('/').filter(Boolean)) {
        acc = acc ? (acc + '/' + seg) : seg;
        let next = node.folders.get(seg);
        if (!next) {
          next = { name: seg, relPath: acc, folders: new Map(), tracks: [], totalCount: 0 };
          node.folders.set(seg, next);
        }
        node = next;
      }
    }
    node.tracks.push(track);
  }

  const orderedTracks: IndexedMediaTrack[] = [];
  const collect = (node: MediaTreeNode): void => {
    const subFolders = [...node.folders.values()].sort((a, b) => naturalCompare(a.name, b.name));
    for (const sub of subFolders) {
      collect(sub);
    }
    for (const tr of node.tracks) {
      tr._treeIndex = orderedTracks.length;
      orderedTracks.push(tr);
    }
  };
  collect(root);

  const countTracks = (node: MediaTreeNode): number => {
    let total = node.tracks.length;
    for (const sub of node.folders.values()) total += countTracks(sub);
    node.totalCount = total;
    return total;
  };
  countTracks(root);

  return { root, orderedTracks };
}

export function renderMediaTreeHtml(
  tree: MediaTreeResult,
  kind: 'audio' | 'video',
  folderRootKey: string,
  playing: MediaTrackMeta | null,
  here: boolean,
  collapsedMediaFolders: ReadonlySet<string>
): string {
  const isVideo = kind === 'video';
  const renderNode = (node: MediaTreeNode, depth: number): string => {
    let html = '';
    const subFolders = [...node.folders.values()].sort((a, b) => naturalCompare(a.name, b.name));
    for (const sub of subFolders) {
      const key = `${kind}:${folderRootKey}|${sub.relPath}`;
      const collapsed = collapsedMediaFolders.has(key);
      const d = Math.min(10, depth);
      html += `<button type="button" class="media-tree-folder${collapsed ? ' collapsed' : ''}" data-depth="${d}" data-media-folder="${esc(key)}">`;
      html += `${MEDIA_TREE_CHEVRON_SVG}`;
      html += `<span class="media-tree-folder-head"><span class="media-tree-folder-name">${esc(sub.name)}</span><span class="media-tree-folder-count">· ${sub.totalCount}</span></span>`;
      html += '</button>';
      html += `<div class="media-tree-children"${collapsed ? ' hidden' : ''}>`;
      html += renderNode(sub, depth + 1);
      html += '</div>';
    }
    for (const track of node.tracks) {
      const index = track._treeIndex ?? 0;
      const current = !!(here && playing && samePath(playing.path, track.path));
      const d = Math.min(10, depth);
      if (isVideo) {
        html += `<button type="button" class="track video-track track-row tree-item${current ? ' current' : ''}" data-depth="${d}" data-video-track="${index}"><span class="idx">${index + 1}</span><span class="title"><span class="title-line"><span class="name">${esc(track.title || '')}</span></span></span><span class="time">${formatDuration(track.durationMs)}</span></button>`;
      } else {
        html += `<button type="button" class="track track-row tree-item${current ? ' current' : ''}" data-depth="${d}" data-track="${index}"><span class="idx">${index + 1}</span><span class="title">${esc(track.title || '')}</span><span class="artist">${esc(track.artist || '')}</span><span class="time">${formatDuration(track.durationMs)}</span></button>`;
      }
    }
    return html;
  };
  return renderNode(tree.root, 0);
}
