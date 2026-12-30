import { memo, useCallback } from "react";
import { AccountSettingsApp } from "../account-settings/account-settings-app.js";
import { BreakFinderApp } from "../break-finder/break-finder-app.js";
import { ChannelPropertiesApp } from "../channels/properties/channel-properties-app.js";
import { ChannelsApp } from "../channels/channels-app.js";
import { CollectionsApp } from "../collections/collections-app.js";
import { CollectionPropertiesApp } from "../collections/properties/collection-properties-app.js";
import type { ProgramId, ProgramTask, WindowId } from "../desktop/contracts.js";
import { propertiesTarget } from "../desktop/programs.js";
import type { PropertiesWindows } from "../desktop/windows/use-properties-windows.js";
import type { AccountProfile } from "../http/contracts/auth.js";
import type { QuickLookReport } from "../http/contracts/quick-look.js";
import { LiveMonitorApp } from "../live-monitor/live-monitor-app.js";
import { MediaLibraryApp } from "../media-library/media-library-app.js";
import { PlexSetupApp } from "../plex-setup/plex-setup-app.js";
import { ProgramGuideApp } from "../program-guide/program-guide-app.js";
import { TvApp, type WatchRequest } from "../tv/tv-app.js";

/**
 * Application composition maps navigation identity to programs without teaching windows domain behavior.
 * Memoized because the shell re-renders on every window move, focus and health poll; a program
 * re-renders only when its own state or these props change. The account changes identity only
 * when it is edited, and the app root keeps `onAccountChanged` stable; the shell keeps
 * `onTmdbKeyChanged`, `onQuickLookSaved`, `onMediaRootsChanged`, `onRecommendationDecided`, `onBreakWorkChanged`, `openProgram`, `watchChannel`, and `markUnsaved` stable, changes
 * `tmdbTaskRequest` only when the tray or Media Library asks, `discoverRequest` only when the tray asks,
 * `watchRequest` only when a channel is watched,
 * and each kind's properties windows only when that kind saves a change.
 */
export const ProgramContents = memo(function ProgramContents({
  id,
  visible,
  connection,
  account,
  onAccountChanged,
  tmdbTaskRequest,
  discoverRequest,
  onTmdbKeyChanged,
  onQuickLookSaved,
  onMediaRootsChanged,
  onRecommendationDecided,
  onBreakWorkChanged,
  openProgram,
  watchRequest,
  watchChannel,
  channelWindows,
  collectionWindows,
  markUnsaved,
}: {
  id: WindowId;
  visible: boolean;
  connection: string;
  account: AccountProfile;
  onAccountChanged: (account: AccountProfile) => void;
  tmdbTaskRequest: number;
  /** Counts requests to open Collections on its Discover dialog. */
  discoverRequest: number;
  /**
   * Tells the shell a key was saved, once its lookup answered, or removed,
   * so its tray re-reads the roots and the key.
   */
  onTmdbKeyChanged: () => void;
  /**
   * Tells the shell the daily look was turned on or off, so it drops what
   * was waiting or follows the look that started.
   */
  onQuickLookSaved: (report: QuickLookReport) => void;
  /**
   * Tells the shell Media Library started a scan or lookup, deleted files, or
   * enabled or disabled a root, or that a channel's Breaks tab gave a folder a
   * type, so its tray follows the job and the files still waiting.
   */
  onMediaRootsChanged: () => void;
  /**
   * Tells the shell Discover accepted, dismissed, or restored a
   * recommendation, so its tray's Collections ready count follows.
   */
  onRecommendationDecided: () => void;
  /**
   * Tells the shell that finding breaks was paused or resumed, or that a
   * channel's commercials changed, which decide whose shows are checked, so its
   * tray's reminders of the work follow.
   */
  onBreakWorkChanged: () => void;
  /**
   * Opens another program, as a refusal's link to where it is resolved does;
   * with a task, opens it on that task, as Media Library's Set up TMDB does.
   */
  openProgram: (id: ProgramId, task?: ProgramTask) => void;
  /** The latest request to watch a channel, which TV tunes to. */
  watchRequest: WatchRequest | undefined;
  /** Opens TV on a channel, as the Watch in My Channels, Channel Properties, and the guide does. */
  watchChannel: (channelId: string) => void;
  channelWindows: PropertiesWindows;
  collectionWindows: PropertiesWindows;
  /** Records whether a window holds unsaved changes, so closing it asks first. */
  markUnsaved: (id: WindowId, dirty: boolean) => void;
}) {
  const openChannels = () => openProgram("channels");
  // Bound to this window and stable, so an editor's dirty effect runs only when it changes.
  const onDirtyChange = useCallback(
    (dirty: boolean) => markUnsaved(id, dirty),
    [id, markUnsaved],
  );
  const target = propertiesTarget(id);
  if (target?.kind === "channel-properties")
    return (
      <ChannelPropertiesApp
        channelId={target.objectId}
        visible={visible}
        windows={channelWindows}
        onDirtyChange={onDirtyChange}
        openProgram={openProgram}
        onWatch={watchChannel}
        onCommercialsChanged={onBreakWorkChanged}
        onFolderTyped={onMediaRootsChanged}
      />
    );
  if (target?.kind === "collection-properties")
    return (
      <CollectionPropertiesApp
        collectionId={target.objectId}
        visible={visible}
        windows={collectionWindows}
        onDirtyChange={onDirtyChange}
        openProgram={openProgram}
      />
    );
  switch (id as ProgramId) {
    case "channels":
      return (
        <ChannelsApp
          visible={visible}
          windows={channelWindows}
          onWatch={watchChannel}
          openProgram={openProgram}
        />
      );
    case "media":
      return (
        <MediaLibraryApp
          visible={visible}
          openProgram={openProgram}
          onMediaRootsChanged={onMediaRootsChanged}
        />
      );
    case "collections":
      return (
        <CollectionsApp
          visible={visible}
          windows={collectionWindows}
          discoverRequest={discoverRequest}
          onRecommendationDecided={onRecommendationDecided}
        />
      );
    case "guide":
      return (
        <ProgramGuideApp
          visible={visible}
          onWatch={watchChannel}
          openProgram={openProgram}
        />
      );
    case "tv":
      return (
        <TvApp
          visible={visible}
          request={watchRequest}
          onOpenChannels={openChannels}
        />
      );
    case "plex":
      return <PlexSetupApp visible={visible} />;
    case "monitor":
      return (
        <LiveMonitorApp
          visible={visible}
          connection={connection}
          openProgram={openProgram}
        />
      );
    case "break-finder":
      return (
        <BreakFinderApp visible={visible} onPauseChanged={onBreakWorkChanged} />
      );
    case "account":
      return (
        <AccountSettingsApp
          visible={visible}
          account={account}
          onAccountChanged={onAccountChanged}
          tmdbTaskRequest={tmdbTaskRequest}
          onTmdbKeyChanged={onTmdbKeyChanged}
          onQuickLookSaved={onQuickLookSaved}
        />
      );
  }
});
