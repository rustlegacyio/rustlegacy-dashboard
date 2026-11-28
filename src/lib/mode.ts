export type Mode = 'system' | 'light' | 'dark';
export const MODES: Mode[] = ['system', 'light', 'dark'];
export const MODE_KEY = 'mode';

/**
 * Inline in <head>, runs before first paint: sets data-theme="light"|"dark" on <html> from the saved
 * choice (localStorage "mode"), or the OS setting for "system", and follows OS changes. Exposes it as
 * window.__applyMode for the switch. Without JavaScript the page stays dark, as before.
 */
export const MODE_SCRIPT = `(function(){var m=matchMedia('(prefers-color-scheme: light)');function a(){var p=null;try{p=localStorage.getItem('${MODE_KEY}')}catch(e){}document.documentElement.setAttribute('data-theme',p==='light'||(p!=='dark'&&m.matches)?'light':'dark')}a();m.addEventListener('change',a);window.__applyMode=a})()`;
