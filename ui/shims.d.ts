/**
 * Ambient shims: CSS side-effect imports are handled by Vite, not tsc.
 * (Must be a global script file — a module-scoped wildcard declaration
 * would not apply to the whole project.)
 */
declare module '*.css';
