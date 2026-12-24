/**
 * Gives a real jsdom video element the playback state jsdom lacks: a clock,
 * buffered ranges, and readiness, set by the test. It records every seek
 * instead of guessing what a browser would show after one.
 */
export class FakeVideo {
  readonly element = document.createElement("video");
  /** Every position the player sought, oldest first. */
  readonly seeks: number[] = [];
  paused = false;
  #clock = 0;
  #ranges: [start: number, end: number][] = [];
  #readyState: number = HTMLMediaElement.HAVE_ENOUGH_DATA;

  constructor() {
    Object.defineProperties(this.element, {
      paused: { get: () => this.paused },
      readyState: { get: () => this.#readyState },
      buffered: {
        get: () => ({
          length: this.#ranges.length,
          start: (index: number) => this.#ranges[index]?.[0],
          end: (index: number) => this.#ranges[index]?.[1],
        }),
      },
      currentTime: {
        get: () => this.#clock,
        set: (seconds: number) => {
          this.seeks.push(seconds);
          this.#clock = seconds;
        },
      },
    });
  }

  /** Runs the clock to `seconds` and says so, as a playing element does. */
  playTo(seconds: number): void {
    this.#clock = seconds;
    this.element.dispatchEvent(new Event("timeupdate"));
  }

  /** Runs out of picture to play on with, though nothing more may arrive. */
  wait(): void {
    this.#readyState = HTMLMediaElement.HAVE_METADATA;
    this.element.dispatchEvent(new Event("waiting"));
  }

  /** Takes in stream data, leaving `ranges` buffered and the element this ready to play on. */
  receive(
    ranges: [start: number, end: number][],
    readyState: number = HTMLMediaElement.HAVE_ENOUGH_DATA,
  ): void {
    this.#ranges = ranges;
    this.#readyState = readyState;
    this.element.dispatchEvent(new Event("progress"));
  }
}
