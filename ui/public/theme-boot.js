/**
 * Pre-paint theme bootstrap (extracted from index.html so the page can run
 * under a Content-Security-Policy without 'unsafe-inline' scripts).
 *
 * Plain ES5: no imports, no async, no DOM APIs beyond document/window — it
 * runs while the page is still parsing. tests/theme-boot.test.ts runs it
 * against a fake window/document.
 */
(function () {
  // the accent used AS TEXT (--accent-text: the sidebar
  // wordmark's coloured syllable, accent-coloured labels) has to follow the
  // picked accent, and it has to be readable on the surface this theme paints.
  // This script runs before the stylesheets are fetched, so it mirrors the
  // values it needs instead of reading them — the same precedent as the
  // <meta theme-color> pair below, and tests/theme-guard.test.ts fails loudly
  // if any of these drift from ui/theme.css / shared/accent.ts. The rule
  // itself is shared/accent.ts' ensureReadableText, inlined in ES5 because
  // this file cannot import: keep the raw accent when it already clears the
  // floor, otherwise mix toward the far end of the page (the ink on a light
  // surface, white on a dark one) in 12 steps and take the first mix that
  // clears. Deterministic, so it agrees with the helper to the hex.
  var THEME_SURFACE_DARK = '#23211e'; // theme-ok (mirrors dark --surface)
  var THEME_SURFACE_LIGHT = '#fbf9f4'; // theme-ok (mirrors light --surface)
  var INK = '#17110d'; // theme-ok (mirrors --accent-on / ACCENT_ON_INK)
  var MIN_CONTRAST = 5; // theme-ok (mirrors ACCENT_TEXT_MIN in shared/accent.ts)

  function chan(c) {
    var s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }

  function rgb(hex) {
    var t = hex.replace('#', '');
    return [
      parseInt(t.substring(0, 2), 16),
      parseInt(t.substring(2, 4), 16),
      parseInt(t.substring(4, 6), 16)
    ];
  }

  function lum(hex) {
    var c = rgb(hex);
    return 0.2126 * chan(c[0]) + 0.7152 * chan(c[1]) + 0.0722 * chan(c[2]);
  }

  function ratio(a, b) {
    var x = lum(a), y = lum(b);
    var hi = x > y ? x : y;
    var lo = x > y ? y : x;
    return (hi + 0.05) / (lo + 0.05);
  }

  function hex2(n) {
    var v = n < 0 ? 0 : n > 255 ? 255 : Math.round(n);
    var s = v.toString(16);
    return s.length < 2 ? '0' + s : s;
  }

  function mix(a, b, t) {
    var A = rgb(a), B = rgb(b);
    return (
      '#' +
      hex2(A[0] + (B[0] - A[0]) * t) +
      hex2(A[1] + (B[1] - A[1]) * t) +
      hex2(A[2] + (B[2] - A[2]) * t)
    );
  }

  function accentText(accent, surface) {
    var bare = accent.charAt(0) === '#' ? accent.substring(1) : accent;
    if (!/^[0-9a-fA-F]{6}$/.test(bare)) return null;
    var c = '#' + bare.toLowerCase();
    if (ratio(c, surface) >= MIN_CONTRAST) return c;
    var toward = lum(surface) > 0.5 ? INK : '#ffffff';
    for (var i = 1; i <= 12; i++) {
      var t = mix(c, toward, i / 12);
      if (ratio(t, surface) >= MIN_CONTRAST) return t;
    }
    var full = mix(c, toward, 1);
    return ratio(full, surface) >= ratio(c, surface) ? full : c;
  }

  try {
    var t = window.sakuga && window.sakuga.bootTheme;
    if (!t || typeof t.accent !== 'string') return;
    var s = document.documentElement.style;
    s.setProperty('--accent', t.accent);
    s.setProperty('--accent-hover', t.hover);
    s.setProperty('--accent-soft', t.soft);
    s.setProperty('--accent-on', t.onAccent);
    // Step 2b: dark / light / auto. This runs BEFORE app.css and
    // mobile.css are fetched, and bootTheme is read synchronously from the
    // preload, so the first paint already uses the saved theme (no dark->
    // light flash). anything but an explicit 'dark' or 'light'
    // follows the OS (the default mode is 'auto' — no perma-dark).
    var mode = t.themeMode;
    var light =
      mode === 'light' ||
      (mode !== 'dark' &&
        window.matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    // the text token is derived against the surface that was just
    // decided, so a light-theme user never paints the dark-theme gold as
    // text (and the reverse never carries a bronze onto navy).
    var txt = accentText(t.accent, light ? THEME_SURFACE_LIGHT : THEME_SURFACE_DARK);
    if (txt) s.setProperty('--accent-text', txt);
    var meta = document.querySelector('meta[theme-color][name]');
    if (meta) meta.setAttribute('content', light ? '#f3efe6' : '#151412');
    // Step 15e: UI scale (80-140) and reduce motion. reduceMotion may be
    // null = follow the OS prefers-reduced-motion preference.
    if (typeof t.uiScale === 'number' && t.uiScale > 0) {
      s.zoom = String(t.uiScale / 100);
    }
    var reduce =
      t.reduceMotion === true || t.reduceMotion === false
        ? t.reduceMotion
        : window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) document.documentElement.classList.add('reduce-motion');
  } catch (e) {
    /* keep theme defaults */
  }
})();
