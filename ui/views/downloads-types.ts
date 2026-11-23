/** what `downloads:list` answers (core/downloads/service.ts snapshot). */
import type { DownloadedItem, DownloadedTitle, DownloadFolderInfo, DownloadJobInfo, DownloadAudio, PlayChoice, QualityPref } from '../../shared/downloads';

export interface SnapshotTitle extends Omit<DownloadedTitle, 'items'> {
  /** the `local` source's title id ("a<anilistId>" / "t<id>") */
  key: string;
  /** sakugalocal:// cover URL ('' = none) */
  cover: string;
  items: Array<DownloadedItem & { watched: boolean }>;
}

export interface DownloadsSnapshot {
  jobs: DownloadJobInfo[];
  titles: SnapshotTitle[];
  folders: DownloadFolderInfo[];
  total: number;
  settings: {
    folders: string[];
    defaultFolder: string | null;
    concurrency: number;
    quality: QualityPref;
    audio: DownloadAudio | null;
    playChoice: PlayChoice;
  };
  rules: Array<import('../../shared/auto-downloads').DownloadRule & { sourceMissing: boolean }>;
  autoPaused: boolean;
}
