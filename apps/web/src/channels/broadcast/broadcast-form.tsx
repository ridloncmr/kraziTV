import { useId, useState } from "react";
import { ChoiceField } from "../../controls/choice-field/choice-field.js";
import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { UnsavedChangesDialog } from "../../controls/dialogs/unsaved-changes-dialog.js";
import { SheetFooter } from "../../controls/sheet-footer/sheet-footer.js";
import { useCloseWindow } from "../../desktop/windows/close-window.js";
import { useUnsavedReport } from "../../desktop/windows/use-unsaved-report.js";
import type {
  BroadcastProfile,
  Channel,
} from "../../http/contracts/channels.js";
import type { VideoEncoderReport } from "../../http/contracts/video-encoder.js";
import { useMutation } from "../../http/resources/use-resource.js";
import { BROADCAST_CHOICES, offeredSizes } from "./broadcast-choices.js";
import { RestartDialog } from "./restart-dialog.js";

const EFFORT_HINT =
  "Low uses about a third of the processor time of Medium at 1080p. The first program after a channel starts uses Low when it is joined in progress, because a viewer is waiting for it.";

/**
 * Edits a channel's broadcast profile, saved by the sheet footer as General
 * is. A save changes nothing on the air, so **Restart channel now…** sits
 * beside the sentence that says so. It restarts with the saved profile,
 * which is why it waits until the fields hold nothing unsaved.
 */
export function BroadcastForm({
  channel,
  path,
  profile,
  encoder,
  onDirtyChange,
}: {
  channel: Channel;
  /** Where the profile saves. */
  path: string;
  /** The profile as saved when the form opened. */
  profile: BroadcastProfile;
  /** What programs encode with now; undefined until read, when nothing is said about it. */
  encoder: VideoEncoderReport | undefined;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const mutation = useMutation();
  const sizeHintId = useId();
  const closeWindow = useCloseWindow();
  const [saved, setSaved] = useState(profile);
  const [draft, setDraft] = useState(profile);
  // Whether Cancel is asking before it discards the fields.
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [restarting, setRestarting] = useState(false);
  const dirty = (Object.keys(draft) as (keyof BroadcastProfile)[]).some(
    (setting) => draft[setting] !== saved[setting],
  );
  useUnsavedReport(dirty, onDirtyChange);
  const sizes = offeredSizes(encoder?.maxCeiling ?? 1080, [
    saved.ceiling,
    draft.ceiling,
  ]);
  const size = sizes.find((choice) => choice.value === draft.ceiling);
  const matchesShows = draft.sizeMode === "auto";
  /** Changes one setting and keeps the rest. */
  const edit = (change: Partial<BroadcastProfile>) =>
    setDraft((current) => ({ ...current, ...change }));
  // Sends the fields; OK closes the window once they saved.
  const save = (closing: boolean) =>
    void mutation.run<BroadcastProfile>(path, "PUT", draft, (stored) => {
      setSaved(stored);
      setDraft(stored);
      if (closing) closeWindow();
    });
  const restartHeld = heldRestartWords(channel.enabled, dirty);
  return (
    <>
      <form onSubmit={(event) => event.preventDefault()}>
        <fieldset
          disabled={mutation.pending}
          className="form-stack channel-settings"
        >
          <div className="field-pair">
            <ChoiceField
              label="Picture size"
              choices={BROADCAST_CHOICES.sizeMode}
              value={draft.sizeMode}
              sharedHintId={sizeHintId}
              onChange={(sizeMode) => edit({ sizeMode })}
            />
            <ChoiceField
              label="Size"
              choices={sizes}
              value={draft.ceiling}
              hint={
                size && encoder && size.value > encoder.maxCeiling
                  ? `${size.label}: not available now, airing at 1080p.`
                  : undefined
              }
              sharedHintId={sizeHintId}
              onChange={(ceiling) => edit({ ceiling })}
            />
            <small id={sizeHintId} className="secondary">
              {matchesShows
                ? "Each show airs at its own size, shape, and frame rate. A larger one is scaled down to this size; a smaller one is never enlarged."
                : "Every show is fitted to one widescreen picture of this size, at 30 frames per second. Use it when a player misbehaves as the picture changes size between shows."}
            </small>
          </div>
          <ChoiceField
            label="Picture quality"
            choices={BROADCAST_CHOICES.quality}
            value={draft.quality}
            onChange={(quality) => edit({ quality })}
          />
          <ChoiceField
            label="Effort"
            choices={BROADCAST_CHOICES.effort}
            value={draft.effort}
            hint={
              encoder?.active === "h264_vaapi"
                ? `The graphics chip is encoding, so Effort only applies when the processor takes over. ${EFFORT_HINT}`
                : EFFORT_HINT
            }
            warning={
              draft.effort === "highest"
                ? "Highest needs a very fast processor for 1080p. If playback stutters, choose Medium."
                : undefined
            }
            onChange={(effort) => edit({ effort })}
          />
          <ChoiceField
            label="Interlacing"
            choices={BROADCAST_CHOICES.deinterlace}
            value={draft.deinterlace}
            hint="Interlaced video from DVDs and old broadcasts shows comb-like stripes on movement. kraziTV fixes it when it knows a file needs it. Always fix treats every file, which softens video that has no stripes."
            onChange={(deinterlace) => edit({ deinterlace })}
          />
          <ChoiceField
            label="4:3 shows"
            choices={BROADCAST_CHOICES.narrowAspect}
            value={draft.narrowAspect}
            disabled={!matchesShows}
            hint={
              matchesShows
                ? "Keep their shape airs a 4:3 picture and lets the player add its own side bars. Fit a widescreen picture draws the bars in."
                : "Always draws side bars beside 4:3 shows."
            }
            onChange={(narrowAspect) => edit({ narrowAspect })}
          />
          <ChoiceField
            label="Sound"
            choices={BROADCAST_CHOICES.sound}
            value={draft.sound}
            hint="Surround sends 5.1 sound to Plex. Files with stereo sound play through the front speakers. In the browser, TV plays surround channels folded down to stereo. This is experimental: if a player has no sound, choose Stereo."
            onChange={(sound) => edit({ sound })}
          />
        </fieldset>
        <div className="restart-line">
          <p>Changes take effect the next time the channel starts.</p>
          <button
            type="button"
            disabled={restartHeld !== undefined || mutation.pending}
            aria-describedby={restartHeld && `restart-held-${channel.id}`}
            onClick={() => setRestarting(true)}
          >
            Restart channel now…
          </button>
        </div>
        {restartHeld && (
          <small id={`restart-held-${channel.id}`} className="secondary">
            {restartHeld}
          </small>
        )}
        <RequestFeedback loading={mutation.pending} error={mutation.error} />
        <SheetFooter
          dirty={dirty}
          busy={mutation.pending}
          onOk={() => save(true)}
          onCancel={() => (dirty ? setConfirmingCancel(true) : closeWindow())}
          onApply={() => save(false)}
        />
      </form>
      {confirmingCancel && (
        <UnsavedChangesDialog
          name={channel.name}
          onDiscard={closeWindow}
          onKeepEditing={() => setConfirmingCancel(false)}
        />
      )}
      {restarting && (
        <RestartDialog
          channelId={channel.id}
          onClose={() => setRestarting(false)}
        />
      )}
    </>
  );
}

/** Why the channel cannot restart now, which the disabled button is described by; nothing when it can. */
function heldRestartWords(
  enabled: boolean,
  dirty: boolean,
): string | undefined {
  if (!enabled) return "This channel is disabled, so it is not on the air.";
  return dirty ? "Apply your changes before restarting." : undefined;
}
