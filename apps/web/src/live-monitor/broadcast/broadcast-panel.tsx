import type { BroadcastState } from "../../http/contracts/broadcast.js";
import { becauseWords, sendingWords, sourceWords } from "./broadcast-words.js";

/**
 * Explains what kraziTV makes of the airing file and why. It only reads: the
 * Broadcast tab, playback hints, and Account Settings change what it reports.
 */
export function BroadcastPanel({
  broadcast,
}: {
  /** Null while nobody watches the channel. */
  broadcast: BroadcastState | null;
}) {
  const source = broadcast && sourceWords(broadcast.item);
  return (
    <fieldset>
      <legend>Broadcast</legend>
      {broadcast ? (
        <dl className="facts">
          {source && (
            <>
              <dt>Source</dt>
              <dd>{source}</dd>
            </>
          )}
          <dt>Sending</dt>
          <dd>{sendingWords(broadcast)}</dd>
          <dt>Because</dt>
          <dd>
            <ul className="broadcast-reasons">
              {becauseWords(broadcast).map((sentence) => (
                <li key={sentence}>{sentence}</li>
              ))}
            </ul>
          </dd>
        </dl>
      ) : (
        <p className="empty-state">
          Nothing is being sent; kraziTV encodes only while someone watches.
        </p>
      )}
    </fieldset>
  );
}
