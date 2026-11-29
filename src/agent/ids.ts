// IDs for sessions.

/**
 * A UUID version 7: a standard UUID whose first 48 bits are the creation time in milliseconds
 * and whose remaining bits are random. IDs made later sort after IDs made earlier, so a list
 * of sessions sorted by ID is also sorted by age. Two IDs made in the same millisecond are
 * both unique, but their order is random.
 */
export function newSessionId(nowMs: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));

  // Write the time into the first 6 bytes, most significant byte first. Bit operators only
  // work on 32 bits in JavaScript, so this uses division instead.
  let time = nowMs;
  for (let index = 5; index >= 0; index--) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }

  // Two fixed fields say what kind of UUID this is: the version (7) and the variant (binary 10).
  bytes[6] = 0x70 | (bytes[6]! & 0x0f);
  bytes[8] = 0x80 | (bytes[8]! & 0x3f);

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Reads the creation time back out of an ID made by `newSessionId`. */
export function sessionIdTime(id: string): Date {
  return new Date(parseInt(id.replace(/-/g, "").slice(0, 12), 16));
}
