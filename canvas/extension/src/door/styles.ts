// The door's own style sheet: the editor's CSS variables pointed at BuildDog's
// theme tokens, and the two small dialogs (rename and delete).
//
// The editor ships a complete stylesheet with its own palette in its own
// variables. This does not restyle it rule by rule, which is how an upgrade of
// the editor turns into a hunt for visual bugs. It re-points the handful of
// variables that the stylesheet already reads at the tokens that the frame is
// given, so that the editor's chrome is made of the same surfaces, edges, ink
// and accent as BuildDog around it.
//
// DARK MODE. The editor has no dark palette for the DRAWING: it inverts the
// canvas with a CSS filter. So the board's own background stays a light colour
// in the file, and only the chrome is mapped here. Because the tokens already
// follow the mode, one mapping serves both.

export const STYLES = `
html, body { height: 100%; margin: 0; }
.cv { position: relative; height: 100%; min-height: 0; }
.cv-editor { position: absolute; inset: 0; }

.cv .excalidraw {
  --island-bg-color: var(--bg-surface-raised);
  --popup-bg-color: var(--bg-surface-raised);
  --popup-secondary-bg-color: var(--bg-surface);
  --default-bg-color: var(--bg-surface);
  --sidebar-bg-color: var(--bg-surface-raised);
  --color-surface-lowest: var(--bg-app);
  --color-surface-low: var(--bg-surface);
  --color-surface-mid: var(--bg-surface-raised);
  --color-surface-high: var(--bg-hover);
  --color-surface-primary-container: var(--accent-primary-soft);

  --default-border-color: var(--border-default);
  --dialog-border-color: var(--border-default);
  --sidebar-border-color: var(--border-default);
  --list-border-color: var(--border-subtle);
  --color-border-outline: var(--border-strong);
  --color-border-outline-variant: var(--border-default);
  --avatar-border-color: var(--border-default);

  --text-primary-color: var(--text-default);
  --color-on-surface: var(--text-default);
  --popup-text-color: var(--text-default);
  --popup-text-inverted-color: var(--text-on-accent);
  --icon-fill-color: var(--text-default);
  --color-icon-white: var(--text-on-accent);
  --color-muted: var(--text-muted);
  --color-muted-darker: var(--text-subtle);
  --color-muted-darkest: var(--text-strong);
  --color-disabled: var(--text-disabled);
  --keybinding-color: var(--text-subtle);
  --input-label-color: var(--text-muted);

  --color-primary: var(--accent-primary);
  --color-primary-hover: var(--accent-primary);
  --color-primary-darker: var(--accent-primary);
  --color-primary-darkest: var(--accent-primary);
  --color-primary-light: var(--accent-primary-soft);
  --color-primary-light-darker: var(--accent-primary-soft);
  --color-brand-hover: var(--accent-primary);
  --color-brand-active: var(--accent-primary);
  --color-on-primary-container: var(--text-default);
  --color-selection: var(--accent-primary);
  --link-color: var(--accent-primary);

  --input-bg-color: var(--bg-surface);
  --input-border-color: var(--border-default);
  --input-hover-bg-color: var(--bg-hover);

  --focus-highlight-color: var(--focus-ring);
  --select-highlight-color: var(--focus-ring);

  --border-radius-md: var(--radius-sm, 6px);
  --border-radius-lg: var(--radius-md, 8px);
}

.cv .excalidraw.theme--dark {
  --list-border-color: var(--border-subtle);
  --popup-bg-color: var(--bg-surface-raised);
}

.cv-agent { display: inline-flex; flex-shrink: 0; align-items: center; height: 24px; padding: 0 10px; border-radius: 999px; background: var(--accent-primary-soft); color: var(--accent-primary); font-size: 12px; white-space: nowrap; }

.cv-note { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; padding: 24px; color: var(--text-muted); text-align: center; background: var(--bg-surface); }

.cv-scrim { position: absolute; inset: 0; z-index: 10; display: flex; align-items: flex-start; justify-content: center; padding-top: 18vh; background: color-mix(in srgb, var(--bg-app) 55%, transparent); }
.cv-dialog { display: flex; flex-direction: column; gap: 14px; width: min(360px, calc(100% - 32px)); padding: 16px; border: 1px solid var(--border-default); border-radius: var(--radius-md, 8px); background: var(--bg-surface-raised); box-shadow: var(--shadow-popover, 0 8px 24px rgb(0 0 0 / 0.2)); color: var(--text-default); }
.cv-dialog p { margin: 0; line-height: 1.45; }
.cv-dialog strong { color: var(--text-strong); font-weight: 600; }
.cv-field { width: 100%; box-sizing: border-box; padding: 7px 9px; border: 1px solid var(--border-default); border-radius: var(--radius-sm, 6px); background: var(--bg-surface); color: var(--text-strong); font: inherit; }
.cv-field:focus { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.cv-buttons { display: flex; justify-content: flex-end; gap: 8px; }
.cv-button { padding: 6px 12px; border: 1px solid var(--border-default); border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text-default); font: inherit; cursor: pointer; }
.cv-button:hover { background: var(--bg-hover); }
.cv-button:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.cv-button[data-kind="primary"] { border-color: transparent; background: var(--accent-primary); color: var(--text-on-accent); }
.cv-button[data-kind="danger"] { border-color: transparent; background: var(--tone-error); color: var(--text-on-accent); }
.cv-error { color: var(--tone-error); font-size: 12px; }
`
