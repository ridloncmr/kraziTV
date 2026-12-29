import { useEffect, useRef, useState } from "react";

/**
 * Tells once an element has been in view, so what is costly to make, such as a
 * frame FFmpeg decodes, is asked for only when the owner can see it.
 */
export function useSeen<T extends Element>() {
  const element = useRef<T>(null);
  const [isSeen, setIsSeen] = useState(false);
  useEffect(() => {
    if (isSeen || !element.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some(({ isIntersecting }) => isIntersecting)) setIsSeen(true);
    });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [isSeen]);
  return { element, isSeen };
}
