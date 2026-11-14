import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ProfileAvatar } from "../../media-dashboard/components/ProfileAvatar";
import { SETUP_COMMANDS, type BrowserResult, type InstallTarget } from "../types";
import {
  cardMode,
  installFeedback,
  oneClickDirs,
  oneClickSummary,
  profileStatus,
  tickableDirs,
  toggleAllDirs,
  toggleDir,
  type Feedback,
} from "../lib/quickInstall";

/**
 * One browser: its profiles, and its own install button and feedback.
 *
 * - **One-click (Chrome):** a single switch for the whole browser. PilPod
 *   writes the install key and opens nothing; each profile's line then follows
 *   along — arrives when Chrome opens, waiting for "Enable", added.
 * - **Store page (everything else):** the user ticks profiles (or Select all)
 *   and the button — which says it opens the store page — does exactly that.
 *
 * Per-profile fixes ("Turn on…", "Store page…") open the browser only when the
 * user clicks them, and say so.
 */
export function BrowserInstallCard({
  target,
  onChanged,
}: {
  target: InstallTarget;
  onChanged: () => void;
}) {
  const mode = cardMode(target);
  const browser = target.displayName;
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [confirmStop, setConfirmStop] = useState(false);

  const tickable = mode === "storePage" ? tickableDirs(target) : [];
  const reach = oneClickDirs(target);

  const install = async (dirs: string[]) => {
    if (dirs.length === 0) return;
    setBusy(true);
    setFeedback(null);
    try {
      const results = await invoke<BrowserResult[]>(SETUP_COMMANDS.installApply, {
        picks: [{ osBrowserId: target.osBrowserId, profileDirs: dirs }],
      });
      const result = results[0];
      setFeedback(
        result ? installFeedback(result, browser) : { tone: "info", title: "Nothing to do here." },
      );
      setSelected([]);
    } catch (e) {
      setFeedback({ tone: "error", title: `Couldn't add it to ${browser}`, detail: String(e) });
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const stop = async () => {
    setConfirmStop(false);
    setBusy(true);
    try {
      await invoke(SETUP_COMMANDS.installStopAuto, { browserId: target.osBrowserId });
      setFeedback({
        tone: "info",
        title: "One-click install removed",
        detail: `${browser} removes the companion from profiles where it was added this way. Copies added from the store page stay.`,
      });
    } catch (e) {
      setFeedback({ tone: "error", title: "Couldn't remove one-click install", detail: String(e) });
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  return (
    <article className="xs-ic" aria-label={browser}>
      <header className="xs-ic__head">
        {target.iconUrl ? (
          <img className="xs-ic__icon" src={target.iconUrl} alt="" />
        ) : (
          <span className="xs-ic__icon xs-ic__icon--blank" aria-hidden />
        )}
        <span className="xs-ic__name">{browser}</span>
        {target.registryActive ? <span className="xs-ic__chip">One-click on</span> : null}
        <span className="xs-ic__spacer" />
        {mode === "storePage" && tickable.length > 1 ? (
          <button
            type="button"
            className="xs-btn xs-btn--ghost xs-ic__small"
            disabled={busy}
            onClick={() => setSelected((s) => toggleAllDirs(s, tickable))}
          >
            {tickable.every((d) => selected.includes(d)) ? "Clear" : "Select all"}
          </button>
        ) : null}
      </header>

      <ul className="xs-ic__profiles">
        {target.profiles.map((p) => {
          const key = p.dir || "root";
          const status = profileStatus(p, target);
          const canTick = mode === "storePage" && tickable.includes(p.dir);
          const willGet = mode === "oneClick" && !target.registryActive && reach.includes(p.dir);
          const inputId = `xs-ic-${target.osBrowserId}-${key}`;
          const body = (
            <>
              <ProfileAvatar profile={p} size={24} />
              <span className="xs-ic__text">
                <span className="xs-ic__pname">{p.name}</span>
                {p.email ? <span className="xs-ic__meta">{p.email}</span> : null}
              </span>
            </>
          );
          return (
            <li key={key} className="xs-ic__profile">
              {mode === "storePage" ? (
                <input
                  id={inputId}
                  type="checkbox"
                  checked={canTick ? selected.includes(p.dir) : p.companion === "installed"}
                  disabled={!canTick || busy}
                  onChange={() => setSelected((s) => toggleDir(s, p.dir))}
                />
              ) : (
                <span
                  className={`xs-ic__mark${willGet ? " xs-ic__mark--on" : ""}`}
                  aria-hidden
                  title={willGet ? "Will get the companion" : undefined}
                />
              )}
              {mode === "storePage" ? (
                <label htmlFor={inputId} className="xs-ic__who">
                  {body}
                </label>
              ) : (
                <span className="xs-ic__who">{body}</span>
              )}
              {status ? (
                <span className={`xs-ic__status xs-ic__status--${status.tone}`}>{status.text}</span>
              ) : null}
              {status?.fix ? (
                <button
                  type="button"
                  className="xs-btn xs-btn--ghost xs-ic__small"
                  disabled={busy}
                  onClick={() => void install([p.dir])}
                  title={
                    status.fix === "turnOn"
                      ? `Opens ${browser}'s extensions page in ${p.name}`
                      : `Opens the store page in ${p.name}`
                  }
                >
                  {status.fix === "turnOn" ? "Turn on…" : "Store page…"}
                </button>
              ) : null}
            </li>
          );
        })}
      </ul>

      <p className="xs-ic__note">
        {mode === "oneClick"
          ? oneClickSummary(target)
          : `${browser} can't add extensions without opening — this opens the store page in each selected profile.`}
      </p>

      <footer className="xs-ic__foot">
        {feedback ? (
          <div className={`xs-ic__feedback xs-ic__feedback--${feedback.tone}`} role="status">
            <strong>{feedback.title}</strong>
            {feedback.detail ? <span>{feedback.detail}</span> : null}
          </div>
        ) : (
          <span className="xs-ic__spacer" />
        )}

        {mode === "oneClick" && !target.registryActive && reach.length > 0 ? (
          <button
            type="button"
            className="xs-btn xs-btn--primary"
            disabled={busy}
            onClick={() => void install(reach)}
          >
            {busy ? "Adding…" : `Install in ${browser}`}
          </button>
        ) : null}

        {mode === "oneClick" && target.registryActive ? (
          confirmStop ? (
            <span className="xs-ic__confirm">
              <span>Removes it from every profile it was added to this way.</span>
              <button type="button" className="xs-btn xs-btn--ghost xs-ic__small" onClick={() => void stop()}>
                Remove
              </button>
              <button
                type="button"
                className="xs-btn xs-btn--ghost xs-ic__small"
                onClick={() => setConfirmStop(false)}
              >
                Keep
              </button>
            </span>
          ) : (
            <button
              type="button"
              className="xs-btn xs-btn--ghost xs-ic__small"
              disabled={busy}
              onClick={() => setConfirmStop(true)}
            >
              Stop one-click
            </button>
          )
        ) : null}

        {mode === "storePage" ? (
          <button
            type="button"
            className="xs-btn xs-btn--primary"
            disabled={busy || selected.length === 0}
            onClick={() => void install(selected)}
          >
            {busy
              ? "Opening…"
              : selected.length > 0
                ? `Open store page (${selected.length})`
                : "Open store page"}
          </button>
        ) : null}
      </footer>
    </article>
  );
}
