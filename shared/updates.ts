/** app update state (core/updater.ts -> Settings > Updates). */
export type UpdateState = 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'ready' | 'error' | 'unsupported';

export interface UpdateStatus {
  state: UpdateState;
  current: string;
  latest: string | null;
  percent: number;
  error: string;
  /** why updating is not possible here (state 'unsupported') */
  reason: string;
  checkedAt: number | null;
}

