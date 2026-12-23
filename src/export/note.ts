/** Every file made here says where it was taken: dropped onto the window, it leads back there. */

import { readFilmNote } from './mp4';
import { readPngText } from './png';

/** The place noted in a picture or film, as text for `App.goTo`. */
export async function placeOf(file: Blob): Promise<string | null> {
  return (await readPngText(file)).Comment ?? (await readFilmNote(file));
}

/** Calls `arrived` for every file that is dropped onto the page, with its note if it has one. */
export function onDrop(arrived: (note: string | null) => void): void {
  const files = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;
  window.addEventListener('dragover', (e) => {
    if (files(e)) e.preventDefault();
  });
  window.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files[0];
    // Without this the browser would leave the page to show the file.
    if (files(e)) e.preventDefault();
    if (file) void placeOf(file).catch(() => null).then(arrived);
  });
}
