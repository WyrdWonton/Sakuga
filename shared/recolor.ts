/**
 * Runtime logo recolor.
 *
 * The bundled SVG logos self-color with `var(--accent, <default hex>)` +
 * currentColor, which only works when inlined into the app HTML. The
 * window/tray icons are rasterized in an offscreen canvas instead, so the
 * CSS variable must be replaced with a concrete hex color first. Pure
 * string transform — unit tested, no DOM.
 */
export function recolorSvg(svgText: string, color: string): string {
  const hex = color.trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(hex)) return svgText;
  return svgText.replace(
    /var\(\s*--accent\s*,\s*#[0-9a-fA-F]{3,8}\s*\)/g,
    hex
  );
}
