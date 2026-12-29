import { act } from "@testing-library/react";

/**
 * Stands in for the IntersectionObserver jsdom lacks, since it lays nothing
 * out: an element is in view only once the test scrolls to it.
 */
export class FakeIntersectionObserver {
  static readonly #watched = new Map<Element, FakeIntersectionObserver>();
  readonly #report: (entries: { isIntersecting: boolean }[]) => void;

  constructor(report: (entries: { isIntersecting: boolean }[]) => void) {
    this.#report = report;
  }

  /** Reports at once that the element is out of view, as a browser does. */
  observe(element: Element): void {
    FakeIntersectionObserver.#watched.set(element, this);
    this.#report([{ isIntersecting: false }]);
  }

  /** Forgets every element this one watched. */
  disconnect(): void {
    for (const [element, observer] of FakeIntersectionObserver.#watched)
      if (observer === this) FakeIntersectionObserver.#watched.delete(element);
  }

  /** Brings everything watched inside `container` into view. */
  static scrollTo(container: Element): void {
    act(() => {
      for (const [element, observer] of [...FakeIntersectionObserver.#watched])
        if (container.contains(element))
          observer.#report([{ isIntersecting: true }]);
    });
  }
}
