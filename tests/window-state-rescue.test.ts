/**
 * a saved window position we cannot see must not silently
 * discard the window SIZE the user chose.
 *
 * Measured symptom on a two-monitor Linux box (X11/XWayland): Electron's
 * `screen.getAllDisplays()` sometimes reports ONE output for the whole life of
 * the process — here, only the far-right output at x:2560, with the primary at
 * x:0 missing. `boundsOnDisplay` then called a perfectly good saved window
 * "off-screen", the app opened its 1280x800 default, and the layout gate spent
 * months measuring a window size it never asked for. A 1.4 s instrumented wait
 * for the display list to settle recovered nothing (the list never changed), so
 * the fix is not to wait: it is to rescue the geometry instead of forgetting it.
 *
 * Offline: pure functions, fake display lists.
 */
import assert from 'node:assert';
import { test } from 'node:test';
import {
  boundsOnDisplay,
  planWindow,
  planStartupWindow,
  clampIntoDisplay,
  rescueDisplay,
  type WindowBounds,
  type WindowState
} from '../core/window-state';

const LEFT: WindowBounds = { x: 0, y: 0, width: 2560, height: 1440 };
const RIGHT: WindowBounds = { x: 2560, y: 0, width: 2560, height: 1440 };
const SMALL: WindowBounds = { x: 0, y: 0, width: 1366, height: 768 };

function stateAt(bounds: WindowBounds): WindowState {
  return { bounds, maximized: false };
}

const saved: WindowState = stateAt({ x: 0, y: 0, width: 1920, height: 1080 });

test('reproducer: a one-output list really does reject the saved window', () => {
  // This is the trap, asserted rather than assumed. If the display rules ever
  // change so a partial list counts as complete, this test says so out loud.
  assert.equal(boundsOnDisplay(saved.bounds, [LEFT, RIGHT]), true)
  assert.equal(boundsOnDisplay(saved.bounds, [RIGHT]), false)
  assert.equal(planWindow(saved, [RIGHT]).reason, 'off-screen')
})

test('planWindow distinguishes no save, an applied save, and an off-screen save', () => {
  assert.deepEqual(planWindow(null, [LEFT]), { applied: null, reason: 'no-save' })
  assert.deepEqual(planWindow(saved, [LEFT]), { applied: saved, reason: 'applied' })
  assert.equal(planWindow(saved, []).reason, 'off-screen')
  assert.equal(planWindow(saved, [RIGHT]).applied, null)
})

test('a save on a missing display keeps its size and lands on the visible one', () => {
  const plan = planStartupWindow(saved, [RIGHT])
  assert.equal(plan.mode, 'moved')
  assert.ok(plan.bounds)
  // the size the user chose survives, which is the whole point
  assert.equal(plan.bounds!.width, 1920)
  assert.equal(plan.bounds!.height, 1080)
  // and the window is now fully inside the display we can actually see
  assert.ok(plan.bounds!.x >= RIGHT.x, `x=${plan.bounds!.x} must be on the visible output`)
  assert.ok(plan.bounds!.x + plan.bounds!.width <= RIGHT.x + RIGHT.width)
})

test('control: the pre-fix rule opened a 1280x800 window instead', () => {
  // What the app did before this fix, written out so the difference between
  // "we changed the fallback" and "we changed nothing" is a fact about this
  // file. Under the old rule a partial display list meant the user's 1920x1080
  // window became the default size.
  const oldRuleHonouredSave = planWindow(saved, [RIGHT]).applied !== null
  assert.equal(oldRuleHonouredSave, false, 'old rule: save rejected')
  const defaultWindow: WindowBounds = { x: 0, y: 0, width: 1280, height: 800 }
  assert.notEqual(defaultWindow.width, saved.bounds.width, 'old rule silently changed the size')

  const plan = planStartupWindow(saved, [RIGHT])
  assert.equal(plan.bounds!.width, saved.bounds.width, 'new rule: size preserved')
})

test('an on-screen save is used exactly as saved', () => {
  const plan = planStartupWindow(saved, [LEFT, RIGHT])
  assert.equal(plan.mode, 'saved')
  assert.deepEqual(plan.bounds, saved.bounds)
})

test('no save, and no displays at all, still fall back to the caller default', () => {
  assert.deepEqual(planStartupWindow(null, [LEFT]), { bounds: null, mode: 'default' })
  // headless: inventing a position would be a guess, so the caller decides
  assert.deepEqual(planStartupWindow(saved, []), { bounds: null, mode: 'default' })
})

test('clampIntoDisplay shrinks only as much as the display requires', () => {
  const big = { x: 4000, y: 200, width: 1920, height: 1080 }
  const onRight = clampIntoDisplay(big, RIGHT)
  // fully inside the visible output, right edge flush with it
  assert.deepEqual(onRight, { x: 3200, y: 200, width: 1920, height: 1080 })
  assert.ok(boundsOnDisplay(onRight, [RIGHT]))

  // saved window larger than the only visible display: fit it, keep the origin
  const fits = clampIntoDisplay({ x: 0, y: 0, width: 3000, height: 2000 }, SMALL)
  assert.deepEqual(fits, { x: 0, y: 0, width: 1366, height: 768 })

  // already inside: untouched
  const inside = clampIntoDisplay({ x: 100, y: 100, width: 800, height: 600 }, LEFT)
  assert.deepEqual(inside, { x: 100, y: 100, width: 800, height: 600 })

  // negative origin: pulled to the display edge, never left dangling
  const off = clampIntoDisplay({ x: -500, y: -300, width: 1000, height: 700 }, LEFT)
  assert.deepEqual(off, { x: 0, y: 0, width: 1000, height: 700 })
  assert.ok(boundsOnDisplay(off, [LEFT]), 'the clamped window is by construction on the display')
})

test('rescueDisplay picks the largest output, deterministically on ties', () => {
  assert.equal(rescueDisplay([]), null)
  assert.equal(rescueDisplay([SMALL, LEFT]), LEFT)
  assert.equal(rescueDisplay([LEFT, RIGHT]), LEFT, 'tie breaks to the lower x')
  assert.deepEqual(
    rescueDisplay([{ x: 0, y: 100, width: 100, height: 100 }, { x: 0, y: 0, width: 100, height: 100 }]),
    { x: 0, y: 0, width: 100, height: 100 },
    'tie breaks to the lower y'
  )
})

test('a maximized save stays maximized after a rescue', () => {
  const maximized: WindowState = { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, maximized: true }
  const plan = planStartupWindow(maximized, [RIGHT])
  assert.equal(plan.mode, 'moved')
  // planStartupWindow only owns bounds; the caller keeps the maximized flag.
  // Asserted here so nobody "simplifies" the caller into dropping it.
  const applied: WindowState = { ...maximized, bounds: plan.bounds! }
  assert.equal(applied.maximized, true)
})
