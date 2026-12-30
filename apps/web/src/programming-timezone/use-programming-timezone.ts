import { useResource } from "../http/resources/use-resource.js";

/**
 * Reads the timezone the server judges hours and dates in, so a screen that
 * asks for either can say whose clock they follow.
 */
export function useProgrammingTimezone(visible: boolean) {
  return useResource<{ programmingTimezone: string }>(
    "/programming-timezone",
    visible,
  );
}
