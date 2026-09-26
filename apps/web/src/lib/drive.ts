/**
 * Drive reference parsing.
 *
 * A person attaching a receipt has one of three things on their clipboard: the
 * file id itself, a `/d/<id>/view` link, or an `?id=<id>` link. All three resolve
 * to the same id, and the id is the only value that crosses to the server — the
 * name, MIME type and size are read from Drive, not from the request.
 *
 * A bare id must clear {@link MIN_BARE_ID_LENGTH} characters. Drive ids are
 * 25–44 characters of `[A-Za-z0-9_-]`; without that floor any hyphenated phrase
 * ("my-receipt-please") would pass as an id and produce a pointless 404 from
 * Drive on every attempt.
 */
const DRIVE_HOST = /^https?:\/\/(?:drive|docs)\.google\.com\//i;
const PATH_ID = /\/d\/([A-Za-z0-9_-]{25,})/;
const FOLDER_ID = /\/folders\/([A-Za-z0-9_-]{25,})/;
const QUERY_ID = /[?&]id=([A-Za-z0-9_-]{25,})/;
const BARE_ID = /^[A-Za-z0-9_-]{25,}$/;

/** Drive file ids are never shorter than this. */
export const MIN_BARE_ID_LENGTH = 25;

/** Returns the Drive file id, or `null` when the input is not a usable reference. */
export function parseDriveId(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  if (DRIVE_HOST.test(value)) {
    // `file/d/<id>/view`, `open?id=<id>`, `uc?id=<id>`, `drive/folders/<id>`.
    // A folder id is a real Drive id; Drive rejects it as "not a file", which is
    // a clearer answer than a client-side guess.
    return PATH_ID.exec(value)?.[1] ?? FOLDER_ID.exec(value)?.[1] ?? QUERY_ID.exec(value)?.[1] ?? null;
  }
  return BARE_ID.test(value) ? value : null;
}
