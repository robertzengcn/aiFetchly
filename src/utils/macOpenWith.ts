import { shell } from "electron";

/**
 * Open an AI-created file on macOS with the default associated application.
 *
 * History / why this is not an AppleScript "choose application" dialog:
 * StandardAdditions `choose application` returns an `application` (the
 * default result type). Coercing that with `POSIX path of (chosenApp as
 * alias)` raises error -1700 after the user picks an app, and the file
 * never opens. Electron `shell.openPath` hands the path to Launch Services,
 * so a png/jpeg opens in Preview (or whichever app owns that type).
 */

export type OpenMacFileFn = (filePath: string) => Promise<string>;

/**
 * Open a macOS path with the default associated app.
 * Returns an empty string on success, or the OS error message.
 */
export async function openMacFile(
  filePath: string,
  openPathFn: OpenMacFileFn = (target) => shell.openPath(target)
): Promise<string> {
  return openPathFn(filePath);
}
