/**
 * Pure responsive layout solver for Video Subtitle Reading Mode.
 *
 * Form 1 (readability-first) + equal-priority water-filling between Subtitle and Note panes:
 *   Stage 1: Expand Subtitle (and Note if open) from min -> def (equal-priority water-fill).
 *   Stage 2: Slide Subtitle smoothly from centered over video -> docked at video right edge.
 *   Stage 3: Expand Subtitle (and Note if open) from def -> max (equal-priority water-fill).
 */

export interface PaneWidthSpec {
  readonly min: number;
  readonly def: number;
  readonly max: number;
}

export interface VideoReadingLayoutConfig {
  readonly sub: PaneWidthSpec;
  readonly note: PaneWidthSpec;
  readonly gap: number;
}

export interface WaterFillItem {
  current: number;
  limit: number;
  weight: number;
}

export interface VideoReadingLayoutInput {
  viewW: number;
  viewH: number;
  videoAspect?: number;
  noteOpen?: boolean;
  config?: VideoReadingLayoutConfig;
}

export interface VideoReadingLayoutResult {
  videoW: number;
  subLeft: number;
  subW: number;
  noteW: number;
  stage: number;
}

export const VIDEO_READING_LAYOUT_DEFAULTS: VideoReadingLayoutConfig = Object.freeze({
  sub: Object.freeze({ min: 320, def: 460, max: 680 }),
  note: Object.freeze({ min: 300, def: 400, max: 560 }),
  gap: 20
});

export function waterFill(extra: number, items: WaterFillItem[]): number[] {
  let remaining = Math.max(0, extra);
  const alloc = items.map(() => 0);
  if (remaining <= 0 || items.length === 0) return alloc;

  const active = new Set<number>();
  for (let i = 0; i < items.length; i += 1) {
    if (items[i].limit > items[i].current + 1e-6 && items[i].weight > 0) {
      active.add(i);
    }
  }

  while (remaining > 1e-4 && active.size > 0) {
    let totalWeight = 0;
    for (const i of active) totalWeight += items[i].weight;
    if (totalWeight <= 0) break;

    let spent = 0;
    const capped: number[] = [];
    for (const i of active) {
      const share = remaining * (items[i].weight / totalWeight);
      const room = items[i].limit - (items[i].current + alloc[i]);
      if (share >= room - 1e-4) {
        alloc[i] += room;
        spent += room;
        capped.push(i);
      } else {
        alloc[i] += share;
        spent += share;
      }
    }
    remaining = Math.max(0, remaining - spent);
    if (capped.length === 0) break;
    for (const i of capped) active.delete(i);
  }

  return alloc;
}

export function computeVideoReadingLayout({
  viewW,
  viewH,
  videoAspect = 16 / 9,
  noteOpen = false,
  config = VIDEO_READING_LAYOUT_DEFAULTS
}: VideoReadingLayoutInput): VideoReadingLayoutResult {
  const safeViewW = Math.max(0, Number.isFinite(viewW) ? viewW : 0);
  const safeViewH = Math.max(0, Number.isFinite(viewH) ? viewH : 0);
  const aspect = Number.isFinite(videoAspect) && videoAspect > 0.1 ? videoAspect : (16 / 9);
  const subCfg = config.sub || VIDEO_READING_LAYOUT_DEFAULTS.sub;
  const noteCfg = config.note || VIDEO_READING_LAYOUT_DEFAULTS.note;
  const gap = Number.isFinite(config.gap) ? Math.max(0, config.gap) : VIDEO_READING_LAYOUT_DEFAULTS.gap;

  const natVideoW = safeViewH * aspect;

  let subW = subCfg.min;
  let noteW = noteOpen ? noteCfg.min : 0;

  if (!noteOpen) {
    const budget1 = Math.max(0, safeViewW - gap * 2);
    if (budget1 < subCfg.min) {
      subW = Math.max(0, Math.min(safeViewW, budget1 > 0 ? budget1 : safeViewW));
    } else {
      subW = Math.min(subCfg.def, budget1);
    }
  } else {
    const minSum = subCfg.min + noteCfg.min;
    const availableForMin = Math.max(0, safeViewW - gap * 2);
    if (availableForMin < minSum && minSum > 0) {
      const scale = availableForMin / minSum;
      subW = Math.max(120, subCfg.min * scale);
      noteW = Math.max(120, Math.min(safeViewW - subW, noteCfg.min * scale));
    } else {
      const extra1 = Math.max(0, availableForMin - minSum);
      const [addSub, addNote] = waterFill(extra1, [
        { current: subCfg.min, limit: subCfg.def, weight: Math.max(1, subCfg.def - subCfg.min) },
        { current: noteCfg.min, limit: noteCfg.def, weight: Math.max(1, noteCfg.def - noteCfg.min) }
      ]);
      subW = subCfg.min + addSub;
      noteW = noteCfg.min + addNote;
    }
  }

  const stageWAtStage1 = Math.max(0, safeViewW - noteW);
  const videoW = Math.min(stageWAtStage1, natVideoW);

  const startLeft = Math.max(0, (videoW - subW) / 2);
  const dockLeft = videoW + gap;
  const freeRight = Math.max(0, stageWAtStage1 - videoW);
  const slideNeed = subW + gap * 2;
  const stage1Complete = !noteOpen
    ? subW >= subCfg.def - 0.5
    : (subW >= subCfg.def - 0.5 && noteW >= noteCfg.def - 0.5);

  let subLeft = startLeft;
  if (stage1Complete) {
    const rightAlignedLeft = Math.max(0, stageWAtStage1 - gap - subW);
    subLeft = Math.min(dockLeft, Math.max(startLeft, rightAlignedLeft));
  }

  let stage = 1;
  if (stage1Complete) {
    stage = freeRight >= slideNeed ? 3 : 2;
  }

  if (stage === 3) {
    const extra3 = Math.max(0, freeRight - slideNeed);
    if (!noteOpen) {
      subW = Math.min(subCfg.max, subW + extra3);
    } else {
      const [addSub, addNote] = waterFill(extra3, [
        { current: subW, limit: subCfg.max, weight: 1 },
        { current: noteW, limit: noteCfg.max, weight: 1 }
      ]);
      subW += addSub;
      noteW += addNote;
    }
    subLeft = dockLeft;
  }

  const finalStageW = Math.max(0, safeViewW - noteW);
  const clampedSubW = Math.min(subW, finalStageW);
  const clampedSubLeft = Math.max(0, Math.min(subLeft, Math.max(0, finalStageW - clampedSubW)));
  const finalVideoW = Math.min(finalStageW, videoW);

  return {
    videoW: Math.round(finalVideoW),
    subLeft: Math.round(clampedSubLeft),
    subW: Math.round(clampedSubW),
    noteW: Math.round(noteW),
    stage
  };
}
