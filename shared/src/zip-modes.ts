import { strFromU8 } from 'fflate';

// Which files of a .zip are executable, which fflate's unzip does not tell: the browser reads it of an
// upload before it sends the files, and the server of a backup on restore. The offsets are the zip format's.

/** Starts the record that ends an archive. */
const END_SIGNATURE = 0x06054b50;
/** Bytes of that record, less its comment. */
const END_LENGTH = 22;
/** Starts an entry of the central directory. */
const ENTRY_SIGNATURE = 0x02014b50;
/** Bytes of an entry, less its name, extra field and comment. */
const ENTRY_LENGTH = 46;
/** The systems whose entries carry a Unix mode. */
const ZipSystem = { Unix: 3, MacOs: 19 } as const;
const MODE_SYSTEMS = new Set<number>(Object.values(ZipSystem));
/** The flag of a UTF-8 name. */
const UTF8_NAME = 0x800;
/** A mode is in the upper 16 bits of an entry's attributes. */
const MODE_SHIFT = 16;
/** The permission bit that lets a file's owner run it. */
const OWNER_EXECUTE = 0o100;

/** Where a field is in the record that ends an archive. */
const END_OFFSETS = { count: 10, directory: 16 } as const;
/** Where a field is in an entry. */
const ENTRY_OFFSETS = { system: 5, flags: 8, name: 28, extra: 30, comment: 32, attributes: 38 } as const;

/**
 * Finds the record that ends an archive, which a comment may follow.
 *
 * @param view - The archive.
 * @returns Its offset, or -1 when there is none.
 */
function findEnd(view: DataView): number {
  for (let at = view.byteLength - END_LENGTH; at >= 0; at -= 1) {
    if (view.getUint32(at, true) === END_SIGNATURE) {
      return at;
    }
  }
  return -1;
}

/**
 * Reads which entries of an archive are executable.
 *
 * @param bytes - The archive.
 * @returns True or false by entry name; an entry made on a system without modes is left out.
 */
export function readZipModes(bytes: Uint8Array): Map<string, boolean> {
  const modes = new Map<string, boolean>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = findEnd(view);
  if (end < 0) {
    return modes;
  }
  let at = view.getUint32(end + END_OFFSETS.directory, true);
  for (let left = view.getUint16(end + END_OFFSETS.count, true); left > 0; left -= 1) {
    const isEntry = at + ENTRY_LENGTH <= end && view.getUint32(at, true) === ENTRY_SIGNATURE;
    if (isEntry === false) {
      return modes;
    }
    const nameLength = view.getUint16(at + ENTRY_OFFSETS.name, true);
    const isLatin1 = (view.getUint16(at + ENTRY_OFFSETS.flags, true) & UTF8_NAME) === 0;
    const name = strFromU8(bytes.subarray(at + ENTRY_LENGTH, at + ENTRY_LENGTH + nameLength), isLatin1);
    if (MODE_SYSTEMS.has(view.getUint8(at + ENTRY_OFFSETS.system))) {
      const mode = view.getUint32(at + ENTRY_OFFSETS.attributes, true) >>> MODE_SHIFT;
      modes.set(name, (mode & OWNER_EXECUTE) !== 0);
    }
    const extra = view.getUint16(at + ENTRY_OFFSETS.extra, true) + view.getUint16(at + ENTRY_OFFSETS.comment, true);
    at += ENTRY_LENGTH + nameLength + extra;
  }
  return modes;
}
