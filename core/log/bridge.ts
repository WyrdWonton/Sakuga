/**
 * Renderer -> main log bridge validation.
 * The renderer sends {level, component, message, fields?} over the `log`
 * channel; this validates the shape before it reaches the logger. The
 * logger itself redacts everything before storage.
 */
import { LOG_LEVELS, type LogLevel } from '../../shared/log';
import type { Logger } from './logger';

const MAX_COMPONENT = 64;
const MAX_FIELDS = 50;

export interface RendererLogPayload {
  level: LogLevel;
  component: string;
  message: string;
  fields?: Record<string, unknown>;
}

export function isRendererLogPayload(p: unknown): p is RendererLogPayload {
  if (!p || typeof p !== 'object') return false;
  const o = p as Record<string, unknown>;
  return (
    typeof o.level === 'string' &&
    (LOG_LEVELS as readonly string[]).includes(o.level) &&
    typeof o.component === 'string' &&
    o.component.length > 0 &&
    o.component.length <= MAX_COMPONENT &&
    typeof o.message === 'string' &&
    (o.fields === undefined ||
      (o.fields !== null && typeof o.fields === 'object'))
  );
}

/** Validate and forward a renderer log payload. Returns accepted or not. */
export function acceptRendererLog(
  log: Logger,
  p: unknown
): boolean {
  if (!isRendererLogPayload(p)) return false;
  const raw = p.fields;
  const fields =
    raw !== undefined && Object.keys(raw).length > MAX_FIELDS
      ? Object.fromEntries(
          Object.keys(raw)
            .slice(0, MAX_FIELDS)
            .map((k) => [k, raw[k]])
        )
      : raw;
  log.log(p.level, p.component, p.message, fields);
  return true;
}
