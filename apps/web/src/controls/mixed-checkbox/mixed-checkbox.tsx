import { useEffect, useRef, type InputHTMLAttributes } from "react";

/**
 * A checkbox standing for `total` others: checked while all of them are, and
 * mixed while only some are. The caller decides what a click does to them.
 */
export function MixedCheckbox({
  count,
  total,
  ...input
}: {
  /** How many of the `total` are checked. */
  count: number;
  total: number;
} & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "aria-label" | "disabled" | "onChange"
>) {
  const box = useRef<HTMLInputElement>(null);
  const all = count > 0 && count >= total;
  // Mixed is a DOM property with no attribute, so it is set after render.
  useEffect(() => {
    if (box.current) box.current.indeterminate = count > 0 && !all;
  }, [count, all]);
  return <input {...input} ref={box} type="checkbox" checked={all} />;
}
