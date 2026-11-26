/**
 * Embed resolver — stream-call integration.
 *
 * Pure decision + mapping helpers shared by the `anime:stream` handler in
 * core/ipc.ts. Kept free of Electron so they can be tested hermetically
 * (tests/resolver-stream.test.ts).
 *
 * Hard limit the design notes design notes): the resolver only ever opens the URL an
 * extension's getStream() returned; clients pass ids only, never URLs.
 */
import { isThumbnailTrack } from '../../shared/downloads';
import type { Stream, SubtitleTrack } from '../../shared/extension-api';
import type { ResolveResult } from './capture';

export type EmbedResolverMode = 'auto' | 'always' | 'off';

/**
 * Should this stream be handed to the resolver?
 * - only embed results (hls/mp4 already play natively),
 * - 'off' (or unset) = never, 'auto' = remote clients only,
 *   'always' = everyone,
 * - a per-server override wins over the failure memory
 *   and the mode's client scope: `override === true` forces the resolver,
 *   `override === false` forces the iframe. The global 'off' mode still
 *   wins over an override (the user disabled ad-free playback entirely).
 * - a server remembered as failing falls back quickly instead.
 */
export function shouldResolveEmbed(
  streamType: Stream['type'],
  mode: EmbedResolverMode | undefined,
  isRemote: boolean,
  rememberedFailure: boolean,
  override?: boolean | null
): boolean {
  if (streamType !== 'embed') return false;
  if (!mode || mode === 'off') return false;
  if (override === true) return true;
  if (override === false) return false;
  if (mode === 'auto' && !isRemote) return false;
  if (rememberedFailure) return false;
  return true;
}

/** Failure-memory + cancel key: ids only, never a URL. */
export function streamKey(extensionId: string, serverId: string): string {
  return `${extensionId}::${serverId}`;
}

type SuccessResult = Extract<ResolveResult, { kind: 'hls' | 'mp4' }>;

/**
 * A successful resolve becomes a native hls/mp4 stream. The original embed
 * url is kept in `embedUrl` so the client can fall back to the iframe when
 * native playback fails (spec 3a).
 */
export function toResolvedStream(
  result: SuccessResult,
  embedUrl: string
): Stream {
  // a player's preview-image track ("thumbnails") is captured like a
  // subtitle file but is not one
  const subtitles: SubtitleTrack[] = result.subtitles.filter((t) => !isThumbnailTrack(t as never)).map((t) => ({
    lang: t.label,
    label: t.label,
    url: t.url
  }));
  return {
    url: result.url,
    type: result.kind,
    headers: result.headers,
    subtitles,
    resolved: true,
    embedUrl
  };
}

/** A failed resolve returns the original embed stream + the failure reason. */
export function toFallbackStream(
  stream: Stream,
  failed: Exclude<ResolveResult, SuccessResult>['failed']
): Stream {
  return { ...stream, resolverFailed: failed };
}
