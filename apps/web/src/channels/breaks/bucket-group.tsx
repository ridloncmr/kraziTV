import { RequestFeedback } from "../../controls/dialogs/request-feedback.js";
import { filesWords } from "../../controls/formatting/files-words.js";
import { RowMenu } from "../../controls/popups/row-menu.js";
import { useRowFocus } from "../../controls/selection/use-row-focus.js";
import type {
  BucketMember,
  ChannelBucket,
  ListedBucketMember,
} from "../../http/contracts/channel-buckets.js";
import { useMutation } from "../../http/resources/use-resource.js";
import { memberKey } from "../../media-search/collection-or-item-search.js";
import {
  bucketCountWords,
  bucketName,
  EMPTY_BUCKET,
  leftOutWords,
  memberKindWords,
} from "./breaks-words.js";

/**
 * One bucket: what it holds, how much of it can air, and **Remove** on each
 * member. Removing the last one is how a bucket is turned off, so there is no
 * switch. A refused change is told here, beside the member it kept.
 */
export function BucketGroup({
  path,
  contents,
  stale,
  changed,
}: {
  /** Where this bucket is saved. */
  path: string;
  contents: ChannelBucket;
  /** Whether `contents` may be out of date, when nothing may be written from it. */
  stale: boolean;
  /** Reads the buckets again after an accepted write. */
  changed: () => void;
}) {
  const { bucket, members } = contents;
  const name = bucketName(bucket);
  const saving = useMutation();
  const focus = useRowFocus();
  // Saves the bucket without one of its members; the rest keep their order.
  const remove = (gone: ListedBucketMember) =>
    void saving.run(
      path,
      "PUT",
      {
        members: members.filter((member) => member !== gone).map(toSaved),
      },
      changed,
    );
  return (
    <fieldset>
      <legend>{name}</legend>
      <div ref={focus.list} tabIndex={-1} className="bucket-contents">
        {members.length === 0 ? (
          <p className="secondary">{EMPTY_BUCKET}</p>
        ) : (
          <>
            <div className="table-scroll">
              <table aria-label={name}>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th className="narrow-column">Kind</th>
                    <th className="narrow-column">Can air</th>
                    <th className="narrow-column" aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => {
                    const leftOut = leftOutWords(member);
                    return (
                      <tr key={memberKey(member.source)} ref={focus.row}>
                        <td className="path-cell">
                          {member.name}
                          {leftOut && (
                            <div className="warning-label">{leftOut}</div>
                          )}
                        </td>
                        <td className="narrow-column">
                          {memberKindWords(member)}
                        </td>
                        <td className="narrow-column">
                          {filesWords(member.clipCount)}
                        </td>
                        <td className="narrow-column">
                          <RowMenu
                            label={`Actions for ${member.name} in ${name}`}
                            items={[
                              {
                                label: "Remove",
                                disabled: saving.pending || stale,
                                onSelect: () => remove(member),
                              },
                            ]}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="secondary">{bucketCountWords(contents)}</p>
          </>
        )}
      </div>
      <RequestFeedback loading={saving.pending} error={saving.error} />
    </fieldset>
  );
}

/** Keeps what a write may carry: the server refuses a member as it listed it. */
function toSaved({ source, hours }: ListedBucketMember): BucketMember {
  return { source, hours };
}
