// The door's own style sheet, made of BuildDog's theme tokens so that it
// follows every theme. The frame's kit draws the buttons and the fields
// (`se-button`, `se-input`); the board's own classes start with `sb-`.

export const STYLES = `
html, body { height: 100%; margin: 0; }
body { overflow: hidden; }
.sb { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg-app); color: var(--text-default); }

.sb-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px 16px; padding: 12px 16px; border-bottom: 1px solid var(--border-subtle); }
.sb { width: 100%; overflow: hidden; }
.sb-add-form { display: flex; flex-wrap: wrap; flex: 1 1 320px; gap: 8px; max-width: min(640px, 100%); min-width: 0; }
.sb-add { flex: 1 1 200px; min-width: 0; }
.sb-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; }
.sb-select { width: auto; max-width: 220px; }
.sb-switch { display: inline-flex; align-items: center; gap: 6px; cursor: pointer; white-space: nowrap; }
.sb-switch input { accent-color: var(--accent-primary); margin: 0; }

.sb-middle { position: relative; display: flex; flex: 1; min-height: 0; }
.sb-lanes { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(240px, 1fr); gap: 12px; flex: 1; min-width: 0; padding: 12px 16px 16px; overflow: auto; }
.sb-note { margin: 24px; }
.sb-lane { display: flex; flex-direction: column; min-height: 0; border-radius: var(--radius-lg, 10px); background: var(--bg-surface); border: 1px solid var(--border-subtle); }
.sb-lane-title { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; margin: 0; padding: 10px 12px 6px; font-size: 13px; font-weight: 600; color: var(--text-strong); }
.sb-count { font-weight: 400; color: var(--text-muted); font-variant-numeric: tabular-nums; }
.sb-cards { display: flex; flex-direction: column; gap: 8px; flex: 1; min-height: 48px; padding: 4px 8px 10px; overflow-y: auto; }
.sb-empty { margin: 4px 4px; color: var(--text-muted); font-size: 12px; }
.sb-marker { height: 2px; margin: -5px 4px; border-radius: 1px; background: var(--accent-primary); }

.sb-card { display: flex; flex-direction: column; gap: 4px; padding: 9px 10px; border: 1px solid var(--border-default); border-radius: var(--radius-md, 8px); background: var(--bg-surface-raised); cursor: pointer; user-select: none; }
.sb-card:hover { border-color: var(--border-strong); }
.sb-card:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }
.sb-card.sb-selected { border-color: var(--accent-primary); }
.sb-card.sb-dragging { opacity: 0.45; }
.sb-card-title { color: var(--text-strong); font-weight: 500; line-height: 1.35; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sb-card-line { color: var(--text-muted); font-size: 12px; line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sb-card-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; min-width: 0; color: var(--text-muted); font-size: 12px; }
.sb-card-foot > span { white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
.sb-agent { color: var(--text-default); }
.sb-working { color: var(--accent-primary); }
.sb-pr { display: inline-flex; color: var(--tone-good); }
.sb-pr svg { width: 14px; height: 14px; }
.sb-merged { color: var(--tone-merged); }
.sb-project { padding: 0 6px; border-radius: var(--radius-xs, 4px); background: var(--bg-hover); color: var(--text-default); }
.sb-since { margin-left: auto; font-variant-numeric: tabular-nums; }

.sb-drawer { flex: 0 0 min(440px, 100%); display: flex; flex-direction: column; min-height: 0; border-left: 1px solid var(--border-subtle); background: var(--bg-surface); }
.sb-pane { display: flex; flex-direction: column; gap: 14px; padding: 14px 16px 24px; overflow-y: auto; }
.sb-drawer-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.sb-drawer-title { margin: 0; font-size: 16px; font-weight: 600; line-height: 1.35; color: var(--text-strong); overflow-wrap: anywhere; }
.sb-close { flex-shrink: 0; padding: 0 8px; font-size: 16px; line-height: 24px; }
.sb-project-line { margin: -8px 0 0; }
.sb-review { margin: 0; color: var(--text-strong); font-weight: 500; }
.sb-notice { margin: 0; color: var(--tone-warn); }
.sb-stack { display: flex; flex-direction: column; gap: 8px; }
.sb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.sb-end { justify-content: flex-end; }
.sb-edit-body { font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
.sb-danger { color: var(--tone-error); }
.sb-danger-solid { border-color: transparent; background: var(--tone-error); color: var(--text-on-accent); }
textarea.se-input { resize: vertical; }

.sb-body { line-height: 1.5; overflow-wrap: anywhere; }
.sb-md > :first-child { margin-top: 0; }
.sb-md > :last-child { margin-bottom: 0; }
.sb-md h3, .sb-md h4, .sb-md h5, .sb-md h6 { margin: 14px 0 6px; color: var(--text-strong); font-size: 14px; }
.sb-md p, .sb-md ul, .sb-md ol, .sb-md blockquote, .sb-md pre { margin: 0 0 8px; }
.sb-md ul, .sb-md ol { padding-left: 20px; }
.sb-md blockquote { padding-left: 10px; border-left: 2px solid var(--border-default); color: var(--text-muted); }
.sb-md code { padding: 0 3px; border-radius: var(--radius-xs, 4px); background: var(--bg-hover); font-family: var(--font-mono, ui-monospace, monospace); font-size: 12px; }
.sb-md pre { padding: 8px 10px; border-radius: var(--radius-sm, 6px); background: var(--bg-app); overflow-x: auto; }
.sb-md pre code { padding: 0; background: none; }
.sb-md-link { color: var(--accent-primary); }

.sb-links, .sb-notes, .sb-archive { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }
.sb-link-row { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
.sb-mark { flex-shrink: 0; font-size: 12px; }
.sb-link { padding: 0; border: 0; background: none; color: var(--accent-primary); font: inherit; text-align: left; cursor: pointer; }
.sb-link:hover { text-decoration: underline; }
.sb-href { overflow-wrap: anywhere; user-select: text; }
.sb-link-form .se-input { width: 100%; }
.sb-note-who { display: flex; align-items: baseline; gap: 8px; }
.sb-note-text { white-space: pre-wrap; overflow-wrap: anywhere; }
.sb-archive-row { display: flex; width: 100%; justify-content: space-between; gap: 12px; padding: 6px 8px; border: 0; border-radius: var(--radius-sm, 6px); background: none; color: var(--text-default); font: inherit; text-align: left; cursor: pointer; }
.sb-archive-row:hover { background: var(--bg-hover); }

.sb-scrim { position: absolute; inset: 0; z-index: 10; display: flex; align-items: flex-start; justify-content: center; padding-top: 18vh; background: color-mix(in srgb, var(--bg-app) 55%, transparent); }
.sb-scrim[hidden] { display: none; }
.sb-dialog { display: flex; flex-direction: column; gap: 14px; width: min(380px, calc(100% - 32px)); padding: 16px; border: 1px solid var(--border-default); border-radius: var(--radius-md, 8px); background: var(--bg-surface-raised); box-shadow: var(--shadow-popover, 0 8px 24px rgb(0 0 0 / 0.2)); }
.sb-dialog h2 { margin: 0; font-size: 15px; color: var(--text-strong); }
.sb-dialog p { margin: 0; line-height: 1.45; }

[hidden] { display: none !important; }

@media (max-width: 720px) {
  .sb-add-form { flex-basis: 100%; }
  .sb-lanes { grid-auto-columns: minmax(260px, 85%); scroll-snap-type: x mandatory; }
  .sb-lane { scroll-snap-align: start; }
  .sb-drawer { position: absolute; inset: 0; z-index: 5; flex-basis: auto; border-left: 0; }
}
`
