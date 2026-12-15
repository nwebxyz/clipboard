/**
 * Thrown for every decryption failure: a wrong key, tampered or truncated data,
 * a bad tag, a wrong format. The message is fixed and carries nothing about the
 * cause, so a caller (or a log) can't tell one failure from another and never
 * sees plaintext, keys or secrets.
 */
export class DecryptError extends Error {
  constructor() {
    super("Couldn't decrypt");
    this.name = 'DecryptError';
  }
}
