import { useState } from "react";
import { AccountPicture } from "../branding/avatars/account-picture.js";
import { RequestFeedback } from "../controls/dialogs/request-feedback.js";
import type { AccountProfile } from "../http/contracts/auth.js";
import type { QuickLookReport } from "../http/contracts/quick-look.js";
import { ChangeNameView } from "./change-name-view.js";
import { ChangePasswordView } from "./change-password-view.js";
import { ChangePictureView } from "./change-picture-view.js";
import { ChooseEncoderView } from "./choose-encoder-view.js";
import { LookForFilesView } from "./look-for-files-view.js";
import { SetUpTmdbView } from "./set-up-tmdb-view.js";

/** The program's pages: home, or one task, as XP User Accounts pages are. */
type View =
  "home" | "name" | "picture" | "password" | "tmdb" | "encoder" | "look";

/** What turning the daily look on says; past tense, since it stays after the look ends. */
const LOOK_STARTED =
  "kraziTV started looking for new files. Any it finds will show in Media Library.";

/**
 * Account Settings: the account's picture and name over six task links.
 * Each task is a view inside this window, not a window dialog, and returns
 * home when it finishes or is cancelled. The account belongs to the app
 * root; a change goes up through `onAccountChanged` and comes back as props.
 * Each new `tmdbTaskRequest` from the tray opens the Set up TMDB task, and a
 * saved or removed key is reported through `onTmdbKeyChanged`: a save once
 * the lookup it starts has answered, so the shell reads the started jobs
 * with the key. A saved key comes home with the sentence its lookup earned,
 * which stays until the owner picks another task. A saved daily look goes up
 * through `onQuickLookSaved`, since the shell follows the look it starts.
 */
export function AccountSettingsApp({
  visible,
  account,
  onAccountChanged,
  tmdbTaskRequest,
  onTmdbKeyChanged,
  onQuickLookSaved,
}: {
  visible: boolean;
  account: AccountProfile;
  onAccountChanged: (account: AccountProfile) => void;
  tmdbTaskRequest: number;
  onTmdbKeyChanged: () => void;
  onQuickLookSaved: (report: QuickLookReport) => void;
}) {
  // The page shown, and what the last finished task left to say on home.
  const [{ view, notice }, setPage] = useState<{ view: View; notice: string }>({
    view: "home",
    notice: "",
  });
  /** Shows a page; anything but a sentence given here drops the last one. */
  const setView = (next: View, sentence = "") =>
    setPage({ view: next, notice: sentence });
  // Adjusted during render, not in an effect, so the task shows on the
  // first paint after the tray asks, whether or not this window was open.
  const [handledRequest, setHandledRequest] = useState(0);
  if (tmdbTaskRequest !== handledRequest) {
    setHandledRequest(tmdbTaskRequest);
    setView("tmdb");
  }
  const home = () => setView("home");
  /** The key was removed: the shell re-reads it, and the task goes home. */
  const keyRemoved = () => {
    onTmdbKeyChanged();
    home();
  };
  /** A task's success hands the server's profile to the app root, then goes home. */
  const changed = (changedAccount: AccountProfile) => {
    onAccountChanged(changedAccount);
    home();
  };
  /**
   * The daily look was saved. It goes home only from its own task: the tray
   * or Media Library may have opened Set up TMDB meanwhile, where a token may
   * be half typed.
   */
  const lookSaved = (report: QuickLookReport) => {
    onQuickLookSaved(report);
    setPage((page) =>
      page.view === "look"
        ? { view: "home", notice: report.looking ? LOOK_STARTED : "" }
        : page,
    );
  };
  if (view === "name")
    return (
      <ChangeNameView
        displayName={account.displayName}
        onChanged={changed}
        onCancel={home}
      />
    );
  if (view === "picture")
    return (
      <ChangePictureView
        avatarId={account.avatarId}
        onChanged={changed}
        onCancel={home}
      />
    );
  if (view === "password")
    return <ChangePasswordView onDone={home} onCancel={home} />;
  if (view === "tmdb")
    return (
      <SetUpTmdbView
        onKeyChanged={onTmdbKeyChanged}
        onSaved={(sentence) => setView("home", sentence)}
        onRemoved={keyRemoved}
        onCancel={home}
      />
    );
  if (view === "encoder")
    return (
      <ChooseEncoderView visible={visible} onDone={home} onCancel={home} />
    );
  if (view === "look")
    return (
      <LookForFilesView visible={visible} onSaved={lookSaved} onCancel={home} />
    );
  return (
    <div className="program-page account-settings">
      <header className="account-settings-header">
        <AccountPicture avatarId={account.avatarId} size={64} />
        <h2>{account.displayName}</h2>
      </header>
      <RequestFeedback message={notice} />
      <h3>Pick a task...</h3>
      <ul className="account-settings-tasks">
        <li>
          <button type="button" onClick={() => setView("name")}>
            Change my name
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setView("picture")}>
            Change my picture
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setView("password")}>
            Change my password
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setView("tmdb")}>
            Set up TMDB
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setView("encoder")}>
            Choose video encoder
          </button>
        </li>
        <li>
          <button type="button" onClick={() => setView("look")}>
            Look for new files
          </button>
        </li>
      </ul>
    </div>
  );
}
