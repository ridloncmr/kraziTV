import { readdir } from "node:fs/promises";

const DEVICE_FOLDER = "/dev/dri";

/**
 * Lists the graphics chips VAAPI could encode on, lowest number first. A
 * machine without the folder, such as Windows or a container given no
 * device, has none, so it has no VAAPI candidate rather than a failed one.
 */
export async function listRenderNodes(
  folder: string = DEVICE_FOLDER,
): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const number = /^renderD(\d+)$/.exec(name)?.[1];
      return number === undefined ? [] : [{ name, number: Number(number) }];
    })
    .sort((left, right) => left.number - right.number)
    .map(({ name }) => `${folder}/${name}`);
}
