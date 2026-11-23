/**
 * Renderer-side capability probe. Collected by the Diagnostics
 * page and shown alongside the main-process snapshot. Defensive: every
 * browser API is guarded so this also runs (with nulls/false) in plain node.
 */
import type { RendererCapabilities } from '../shared/diagnostics';

const MEDIA_TYPES: Record<string, string> = {
  h264: 'video/mp4; codecs="avc1.42E01E"',
  hevc: 'video/mp4; codecs="hvc1.1.6.L93.90"',
  vp9: 'video/webm; codecs="vp9"',
  av1: 'video/mp4; codecs="av01.0.05M.08"',
  aac: 'audio/mp4; codecs="mp4a.40.2"',
  opus: 'audio/ogg; codecs="opus"'
};

export function collectRendererCapabilities(): RendererCapabilities {
  const MS = (globalThis as { MediaSource?: { isTypeSupported(t: string): boolean } }).MediaSource;
  let mediaSource: RendererCapabilities['mediaSource'] = null;
  if (MS) {
    mediaSource = {
      h264: MS.isTypeSupported(MEDIA_TYPES.h264),
      hevc: MS.isTypeSupported(MEDIA_TYPES.hevc),
      vp9: MS.isTypeSupported(MEDIA_TYPES.vp9),
      av1: MS.isTypeSupported(MEDIA_TYPES.av1),
      aac: MS.isTypeSupported(MEDIA_TYPES.aac),
      opus: MS.isTypeSupported(MEDIA_TYPES.opus)
    };
  }
  let nativeHls = false;
  try {
    nativeHls =
      document.createElement('video').canPlayType('application/vnd.apple.mpegurl') !== '';
  } catch {
    nativeHls = false;
  }
  let pictureInPicture = false;
  try {
    pictureInPicture =
      'pictureInPictureEnabled' in document &&
      !!(document as Document).pictureInPictureEnabled;
  } catch {
    pictureInPicture = false;
  }
  const nav = (globalThis as { navigator?: { hardwareConcurrency?: number; onLine?: boolean } })
    .navigator;
  return {
    mediaSource,
    nativeHls,
    pictureInPicture,
    hardwareConcurrency: nav?.hardwareConcurrency ?? 0,
    onLine: nav?.onLine ?? null
  };
}
