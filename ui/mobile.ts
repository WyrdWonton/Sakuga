/**
 * Phone layout detection.
 *
 * Sets `body.is-phone` when the viewport is phone-sized: narrow (<820px) on
 * any pointer, or a coarse pointer on a small tablet (<=1024px). Updated
 * live on resize and rotation, so rotating a phone re-flows immediately.
 * Applies in Electron too when the window is narrow (a testing convenience).
 */
const QUERY = '(max-width: 820px), (pointer: coarse) and (max-width: 1024px)';

function apply(): void {
  document.body.classList.toggle('is-phone', window.matchMedia(QUERY).matches);
}

/** True while the phone layout (body.is-phone) is active. */
export function isPhone(): boolean {
  return document.body.classList.contains('is-phone');
}

export function startPhoneDetection(): void {
  apply();
  const mql = window.matchMedia(QUERY);
  mql.addEventListener('change', apply);
  window.addEventListener('resize', apply);
  window.addEventListener('orientationchange', apply);
}

// Module scripts are deferred: the DOM is parsed by the time this runs.
startPhoneDetection();
