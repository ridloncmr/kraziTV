import { MAX_DRIVE_CALLS } from "./drive-call-limit.js";

/**
 * Reads something about every item, keeping their order: singly, or as many at
 * a time as the shared limit allows. The first failure ends it, and no reader
 * starts another item. `read` must wait for each file call it makes.
 */
export async function readEach<Item, Answer>(
  items: readonly Item[],
  read: (item: Item) => Promise<Answer>,
  { oneCallAtATime }: { oneCallAtATime: boolean },
): Promise<Answer[]> {
  const answers: Answer[] = [];
  let failed = false;
  // One iterator shared by every reader hands each item out once.
  const queue = items.entries();
  const readNext = async (): Promise<void> => {
    for (const [index, item] of queue) {
      if (failed) return;
      try {
        answers[index] = await read(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const readers = oneCallAtATime ? 1 : MAX_DRIVE_CALLS;
  await Promise.all(Array.from({ length: readers }, readNext));
  return answers;
}
