// Reads and answers suggested clip types over the API, for tests only; production code must never import this module.
import type { FastifyInstance } from "fastify";

import type {
  SuggestionPage,
  SuggestionSelection,
} from "../clip-types/contracts.js";
import { send } from "./api-requests.js";
import { rootFixture } from "./catalog-fixtures.js";

const URL = "/media-items/clip-type-suggestions";

/**
 * Lists a page of suggestions, failing unless the count route agrees with its
 * total, so every test that lists also checks the two never differ.
 */
export async function listSuggestions(
  server: FastifyInstance,
  query = "limit=200",
): Promise<SuggestionPage> {
  const listed = await send(server, "GET", `${URL}?${query}`);
  if (listed.status !== 200) throw new Error(`Listing said ${listed.status}`);
  const page = listed.body as SuggestionPage;
  const counted = await send(server, "GET", `${URL}/count`);
  const { total } = counted.body as { total: number };
  if (total !== page.total) {
    throw new Error(`The count is ${total}, but the list has ${page.total}`);
  }
  return page;
}

/**
 * Accepts or declines suggestions through the route, as an owner looking at the
 * list as it stands now, and returns its answer.
 */
export async function answerSuggestions(
  server: FastifyInstance,
  answer: "accept" | "decline",
  ...selections: object[]
) {
  const { fingerprint } = await listSuggestions(server, "limit=1");
  return send(server, "POST", `${URL}/${answer}`, { fingerprint, selections });
}

/** Selects a whole ticked group of the fixture root suggested by its folder's name. */
export function namedGroup(
  folder: string,
  overrides: Partial<SuggestionSelection> = {},
): SuggestionSelection {
  return {
    mediaRootId: rootFixture.id,
    evidence: "folder_name",
    folder,
    startsTicked: true,
    ...overrides,
  };
}
