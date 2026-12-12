// The door's own style sheet. It uses only the theme's custom properties, with
// a fallback for each radius and shadow token, so the door follows every theme
// and rounds the way BuildDog does.

export const STYLES = `
.dz { display: grid; grid-template-columns: 264px minmax(0, 1fr); height: 100%; min-height: 0; color: var(--text-default); }
.dz button:not(.se-button) { font: inherit; color: inherit; }
.dz :focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 1px; }

.dz-rail { display: flex; flex-direction: column; min-height: 0; border-right: 1px solid var(--border-subtle); background: var(--bg-surface); }
.dz-rail-head { display: flex; flex-direction: column; gap: 8px; padding: 12px 10px 8px; }
.dz-new { display: flex; align-items: center; gap: 8px; width: 100%; padding: 7px 10px; border: 1px dashed var(--border-default); border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text-muted); cursor: pointer; text-align: left; }
.dz-new:hover { background: var(--bg-hover); color: var(--text-default); }
.dz-new[aria-current="true"] { background: var(--bg-selected); color: var(--text-strong); border-style: solid; }
.dz-search { width: 100%; box-sizing: border-box; }
.dz-rows { list-style: none; margin: 0; padding: 0 6px 12px; overflow-y: auto; flex: 1; min-height: 0; }
.dz-row { display: flex; align-items: flex-start; gap: 10px; width: 100%; padding: 7px 8px; border: 0; border-radius: var(--radius-sm, 6px); background: transparent; cursor: pointer; text-align: left; }
.dz-row:hover { background: var(--bg-hover); }
.dz-row[aria-current="true"] { background: var(--bg-selected); }
.dz-row-text { display: flex; flex-direction: column; min-width: 0; flex: 1; gap: 2px; }
.dz-row-title { display: flex; align-items: center; gap: 6px; color: var(--text-strong); }
.dz-row-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1; }
.dz-row-line { color: var(--text-muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.dz-row-line[data-broken="true"] { color: var(--tone-warn); white-space: normal; word-break: break-all; }
.dz-chip { width: 12px; height: 12px; margin-top: 3px; flex-shrink: 0; border-radius: var(--radius-xs, 3px); }
.dz-chip[data-empty="true"] { border: 1px dashed var(--border-default); }
.dz-new-mark { flex-shrink: 0; padding: 0 6px; border-radius: var(--radius-xs, 3px); background: color-mix(in srgb, var(--accent-primary) 15%, transparent); color: var(--accent-primary); font-size: 11px; line-height: 18px; }
.dz-rail-note { padding: 8px 12px; color: var(--text-muted); font-size: 12px; }

.dz-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
.dz-head { display: flex; align-items: center; gap: 12px; min-height: 44px; padding: 6px 16px; border-bottom: 1px solid var(--border-subtle); }
.dz-head-name { margin: 0; font-size: 15px; font-weight: 600; color: var(--text-strong); white-space: nowrap; }
.dz-path { min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; color: var(--text-muted); font-size: 12px; user-select: all; -webkit-user-select: all; cursor: text; }
.dz-path > bdi { direction: ltr; unicode-bidi: isolate; }
.dz-actions { display: flex; gap: 6px; flex-shrink: 0; margin-left: auto; }

.dz-tabs { display: flex; align-items: stretch; gap: 2px; min-height: 36px; padding: 0 12px; border-bottom: 1px solid var(--border-default); overflow-x: auto; flex-shrink: 0; }
.dz-tab { display: flex; align-items: center; gap: 6px; padding: 0 10px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--text-muted); cursor: pointer; white-space: nowrap; }
.dz-tab:hover { color: var(--text-default); }
.dz-tab[aria-selected="true"] { color: var(--text-strong); border-bottom-color: var(--accent-primary); }
.dz-tab-count { color: var(--text-subtle); font-size: 12px; }

.dz-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.dz-panel { padding: 8px 16px 32px; }
.dz-note { margin: 0; padding: 8px 16px 0; color: var(--text-muted); font-size: 12px; }
.dz-section { margin-top: 20px; }
.dz-section-head { display: flex; align-items: center; gap: 8px; margin: 0 0 8px; }
.dz-section-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--text-strong); }
.dz-section-count { color: var(--text-subtle); font-size: 12px; }
.dz-stage { border-radius: var(--radius-lg, 10px); background: var(--bg-surface-raised); overflow: hidden; }
.dz-muted { margin: 6px 0 0; color: var(--text-muted); font-size: 12px; }

.dz-token-row { display: flex; align-items: center; gap: 12px; padding: 6px 0; border-bottom: 1px solid var(--border-subtle); min-width: 0; }
.dz-token-row:last-child { border-bottom: 0; }
.dz-token-name { min-width: 0; overflow-wrap: anywhere; }
.dz-swatch { width: 20px; height: 20px; flex-shrink: 0; border-radius: var(--radius-xs, 3px); border: 1px solid var(--border-subtle); }
.dz-space { flex-shrink: 0; background: var(--accent-primary-soft); }
.dz-size { width: 64px; flex-shrink: 0; border-radius: var(--radius-xs, 3px); background: var(--bg-selected); }
.dz-radius { width: 28px; height: 28px; flex-shrink: 0; border: 1px solid var(--border-default); background: var(--bg-surface-raised); }
.dz-shadow { width: 28px; height: 28px; flex-shrink: 0; border-radius: var(--radius-xs, 3px); background: var(--bg-surface-raised); }
.dz-leading { display: block; max-width: 24ch; }

.dz-pager { display: flex; align-items: center; gap: 8px; margin-top: 20px; color: var(--text-muted); font-size: 12px; }
.dz-pager > span { margin-right: auto; }

.dz-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; height: 100%; padding: 32px; text-align: center; }
.dz-state-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--text-strong); }
.dz-state-body { margin: 0; max-width: 44ch; color: var(--text-muted); }
.dz-state-detail { margin: 0; max-width: 60ch; color: var(--text-muted); font-size: 12px; overflow-wrap: anywhere; user-select: all; -webkit-user-select: all; }
.dz-state-actions { display: flex; gap: 8px; margin-top: 4px; }

.dz-confirm { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; margin: 12px 16px 0; padding: 10px 12px; border: 1px solid var(--border-default); border-radius: var(--radius-md, 8px); background: var(--bg-surface-raised); }
.dz-confirm-text { flex: 1; min-width: 24ch; }
.dz-confirm-title { margin: 0; color: var(--text-strong); font-weight: 600; }
.dz-confirm-body { margin: 2px 0 0; color: var(--text-muted); font-size: 12px; }
.dz-error { margin: 12px 16px 0; padding: 8px 12px; border: 1px solid var(--tone-error); border-radius: var(--radius-md, 8px); color: var(--text-default); overflow-wrap: anywhere; }

.dz-add { padding: 20px 24px 32px; }
.dz-target { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; }
.dz-target select { min-width: 220px; }
.dz-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 20px; }
.dz-card { display: flex; flex-direction: column; gap: 6px; padding: 4px; border: 0; border-radius: var(--radius-lg, 10px); background: transparent; cursor: pointer; text-align: left; }
.dz-card:hover:not(:disabled) { background: var(--bg-hover); }
.dz-card:disabled { opacity: 0.5; cursor: not-allowed; }
.dz-card-stage { height: 132px; border-radius: var(--radius-md, 8px); overflow: hidden; pointer-events: none; }
.dz-card-plain { display: flex; align-items: center; justify-content: center; gap: 8px; height: 132px; border: 1px dashed var(--border-default); border-radius: var(--radius-md, 8px); color: var(--text-muted); }
.dz-card-name { color: var(--text-default); padding: 0 4px; }
.dz-card-busy { color: var(--text-muted); font-size: 12px; padding: 0 4px; }
`
