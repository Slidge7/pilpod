import "./SpaceWallsPanel.css";
import { prettyWallpaperName } from "../../../../media-dashboard";
import { IconFolderOpen, IconImage, IconSkipBack, IconSkipForward } from "../../../../../shared/ui/icons";
import type { SpaceWallState } from "../hooks/useSpaceWallpapers";
import { SPACE_WALL_FIT_OPTIONS, SPACE_WALL_SHAPE_OPTIONS } from "../lib/walls";

type Props = {
  wallState: SpaceWallState;
  open: boolean;
  /** "Manage…" link to the wallpaper settings page; hidden when not given. */
  onOpenWallpaperSettings?: () => void;
};

/** The walls popover: on / off, shape, 360° sky choice and sliders, or wall fit. */
export function SpaceWallsPanel({ wallState: ws, open, onOpenWallpaperSettings }: Props) {
  const domeIndex = Math.max(1, ws.domeNames.indexOf(ws.domeCurrent ?? "") + 1);
  return (
    <div
      className="sky-space-walls-panel"
      hidden={!open}
      data-space-ui
      role="dialog"
      aria-label="Space wall wallpapers and 360° environments"
    >
      <div className="sky-space-walls-panel__head">
        <span className="sky-space-walls-panel__title">
          <IconImage />
          Space Walls
        </span>
        <button
          type="button"
          className={`sky-btn sky-space-walls-panel__toggle${ws.enabled ? " is-active" : ""}`}
          onClick={() => ws.setEnabled(!ws.enabled)}
          aria-pressed={ws.enabled}
          title={ws.enabled ? "Hide walls & 360° sky" : "Show walls & 360° sky"}
        >
          {ws.enabled ? "On" : "Off"}
        </button>
      </div>

      <div className="sky-space-walls-panel__shapes" role="group" aria-label="Wall shape mode">
        {SPACE_WALL_SHAPE_OPTIONS.map((opt) => {
          const isSelected = ws.enabled && ws.shape === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              className={`sky-btn${isSelected ? " is-active" : ""}`}
              onClick={() => {
                if (!ws.enabled) ws.setEnabled(true);
                ws.setShape(opt.id);
              }}
              title={opt.title}
              aria-pressed={isSelected}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <div className="sky-space-walls-panel__sub">
        <span className="sky-space-walls-panel__name" title={ws.activeLabel ?? undefined}>
          {ws.enabled ? (ws.activeLabel ?? (ws.shape === "dome" ? "360° sky" : "PilPod wallpapers")) : "Walls hidden"}
        </span>
        {ws.enabled ? (
          ws.shape === "dome" ? (
            <span className="sky-space-walls-panel__meta">
              {ws.domeIsCustom
                ? "Custom 360°"
                : ws.domeNames.length > 0
                  ? `${domeIndex} / ${ws.domeNames.length}`
                  : "360°"}
            </span>
          ) : ws.availableCount > 0 ? (
            <span className="sky-space-walls-panel__meta">
              {ws.shape === "cylinder" ? "360° ring (+1, +2, +3)" : "4 walls (+1, +2, +3)"}
            </span>
          ) : null
        ) : null}
      </div>

      {ws.shape === "dome" ? (
        <>
          {ws.domeNames.length > 0 ? (
            <div className="sky-space-walls-panel__section">
              <span className="sky-space-walls-panel__label">360° Environments</span>
              <div className="sky-space-walls-panel__dome-grid" role="listbox" aria-label="360° sky environments">
                {ws.domeNames.map((name) => {
                  const selected = ws.enabled && !ws.domeIsCustom && ws.domeCurrent === name;
                  const label = prettyWallpaperName(name);
                  return (
                    <button
                      key={name}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      className={`sky-btn sky-space-walls-panel__dome-item${selected ? " is-active" : ""}`}
                      disabled={!ws.enabled}
                      onClick={() => ws.selectDome(name)}
                      title={label}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          <div className="sky-space-walls-panel__sliders">
            <label className="sky-space-walls-panel__slider">
              <span className="sky-space-walls-panel__slider-row">
                <span>Rotate</span>
                <span>{ws.domeYawDeg}°</span>
              </span>
              <input
                type="range"
                min={0}
                max={360}
                step={1}
                value={ws.domeYawDeg}
                disabled={!ws.enabled}
                onChange={(e) => ws.setDomeYawDeg(Number(e.target.value))}
                onDoubleClick={() => ws.setDomeYawDeg(0)}
                title="Rotate 360° panorama horizontally (double-click to reset)"
              />
            </label>
            <label className="sky-space-walls-panel__slider">
              <span className="sky-space-walls-panel__slider-row">
                <span>Horizon</span>
                <span>{ws.domeHorizonDeg > 0 ? `+${ws.domeHorizonDeg}°` : `${ws.domeHorizonDeg}°`}</span>
              </span>
              <input
                type="range"
                min={-30}
                max={30}
                step={1}
                value={ws.domeHorizonDeg}
                disabled={!ws.enabled}
                onChange={(e) => ws.setDomeHorizonDeg(Number(e.target.value))}
                onDoubleClick={() => ws.setDomeHorizonDeg(0)}
                title="Shift 360° sky horizon elevation up or down (double-click to reset)"
              />
            </label>
          </div>

          <div className="sky-space-walls-panel__nav">
            <button
              type="button"
              className="sky-btn"
              onClick={ws.prevDome}
              disabled={ws.domeNames.length < 2}
              title="Previous 360° environment"
              aria-label="Previous 360° environment"
            >
              <IconSkipBack />
              Prev
            </button>
            <button
              type="button"
              className="sky-btn"
              onClick={ws.nextDome}
              disabled={ws.domeNames.length < 2}
              title="Next 360° environment"
              aria-label="Next 360° environment"
            >
              Next
              <IconSkipForward />
            </button>
            <button
              type="button"
              className="sky-btn sky-space-walls-panel__custom"
              onClick={() => void ws.pickCustomDome()}
              title="Load a custom 2:1 equirectangular 360° image from disk"
            >
              <IconFolderOpen />
              Custom 360°…
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="sky-space-walls-panel__section">
            <span className="sky-space-walls-panel__label">Wall fit</span>
            <div className="sky-space-walls-panel__fits" role="group" aria-label="Wall wallpaper fit and alignment">
              {SPACE_WALL_FIT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`sky-btn${ws.fit === opt.id ? " is-active" : ""}`}
                  disabled={!ws.enabled}
                  onClick={() => ws.setFit(opt.id)}
                  title={opt.title}
                  aria-pressed={ws.fit === opt.id}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="sky-space-walls-panel__nav">
            <button
              type="button"
              className="sky-btn"
              onClick={ws.prevWallpaper}
              disabled={ws.availableCount < 2}
              title="Previous Space wallpaper (shifts all 4 walls)"
              aria-label="Previous Space wallpaper"
            >
              <IconSkipBack />
              Prev
            </button>
            <button
              type="button"
              className="sky-btn"
              onClick={ws.nextWallpaper}
              disabled={ws.availableCount < 2}
              title="Next Space wallpaper (shifts all 4 walls)"
              aria-label="Next Space wallpaper"
            >
              Next
              <IconSkipForward />
            </button>
            <button
              type="button"
              className="sky-btn sky-space-walls-panel__custom"
              onClick={() => void ws.pickCustomWallpapers()}
              title="Pick custom wall images for Space"
            >
              <IconFolderOpen />
              Custom…
            </button>
            {ws.source === "custom" ? (
              <button
                type="button"
                className="sky-link sky-space-walls-panel__manage"
                onClick={ws.useBundledWallpapers}
                title="Switch back to Space's built-in wallpapers"
              >
                Built-in
              </button>
            ) : onOpenWallpaperSettings ? (
              <button
                type="button"
                className="sky-link sky-space-walls-panel__manage"
                onClick={onOpenWallpaperSettings}
              >
                Manage…
              </button>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
