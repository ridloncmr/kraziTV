import { useState } from "react";
import { CheckboxOption } from "../controls/checkbox-option/checkbox-option.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type {
  VideoEncoderChoice,
  VideoEncoderReport,
} from "../http/contracts/video-encoder.js";
import { useMutation } from "../http/resources/use-resource.js";
import {
  useVideoEncoder,
  VIDEO_ENCODER_PATH,
} from "../video-encoder/use-video-encoder.js";
import { AccountTaskForm } from "./account-task-form.js";
import {
  automaticEncoderWords,
  USES_PROCESSOR,
} from "./automatic-encoder-words.js";
import { useAccountTask } from "./use-account-task.js";

/**
 * Account Settings' **Choose video encoder** task: whether programs may use
 * the graphics chip kraziTV found, for the whole server. **Test encoder**
 * checks again without saving or changing the choice, and the owner can
 * still save or cancel while it runs.
 */
export function ChooseEncoderView({
  visible,
  onDone,
  onCancel,
}: {
  /** False while the window is minimized, which pauses following a check. */
  visible: boolean;
  onDone: () => void;
  onCancel: () => void;
}) {
  const encoder = useVideoEncoder(visible);
  // The owner's pick, once they made one; until then the saved choice shows.
  const [picked, setPicked] = useState<VideoEncoderChoice>();
  const choice = picked ?? encoder.data?.choice;
  const task = useAccountTask(
    VIDEO_ENCODER_PATH,
    "PUT",
    () => ({ body: { choice } }),
    onDone,
  );
  const test = useMutation();
  const [testResult, setTestResult] = useState("");
  const checking = test.pending || encoder.data?.checking === true;

  /** Checks again, says what was found, and reads the setting to show it. */
  function testEncoder() {
    setTestResult("");
    void test.run<VideoEncoderReport>(
      `${VIDEO_ENCODER_PATH}/test`,
      "POST",
      undefined,
      (report) => {
        setTestResult(`Test finished: ${automaticEncoderWords(report)}.`);
        encoder.refresh();
      },
    );
  }

  return (
    <AccountTaskForm
      title="Choose video encoder"
      submitLabel="Save"
      task={task}
      submitDisabled={choice === undefined}
      onCancel={onCancel}
    >
      {encoder.data && (
        <>
          <div role="radiogroup" aria-label="Video encoder">
            <CheckboxOption
              radio="video-encoder"
              label="Automatic"
              description={automaticEncoderWords(encoder.data)}
              checked={choice === "auto"}
              onChange={() => setPicked("auto")}
            />
            <CheckboxOption
              radio="video-encoder"
              label="Software only"
              description={USES_PROCESSOR}
              checked={choice === "software"}
              onChange={() => setPicked("software")}
            />
          </div>
          <button type="button" disabled={checking} onClick={testEncoder}>
            Test encoder
          </button>
        </>
      )}
      <RequestFeedback
        loading={encoder.data === undefined ? encoder.loading : checking}
        error={test.error ?? encoder.error}
        message={testResult}
      />
      <p>A changed choice applies from the next program on each channel.</p>
    </AccountTaskForm>
  );
}
