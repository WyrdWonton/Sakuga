/**
 * Runtime type guard for the renderer bundle.
 *
 * shared/extension-api.ts is the canonical source of the API *types* and
 * also defines this guard for the main process (tsc-compiled, no bundler).
 * However, the renderer bundle (Vite root is ui/) elides the value export
 * when the module is imported from outside the root, so the renderer uses
 * this in-root copy instead. Keep the two implementations in sync.
 */
import type { ExtensionError, Result } from '../shared/extension-api';

export function isExtensionError<T>(r: Result<T>): r is ExtensionError {
  return !!r && typeof r === 'object' && (r as ExtensionError).error === true;
}
