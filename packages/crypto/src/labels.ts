/**
 * Domain-separation labels. Each is mixed into exactly one hash, key derivation
 * or signature, so a value made for one purpose can never be replayed as
 * another. Changing a label is a format change: bump its version suffix.
 */
export const LABELS = {
  header: 'clipboard.now header v1',
  body: 'clipboard.now body v1',
  wrap: 'clipboard.now wrap v1',
  confirm: 'clipboard.now confirm v1',
  commit: 'clipboard.now commit v1',
  device: 'clipboard.now device v1',
  ownerKey: 'clipboard.now owner key v1',
  memberKey: 'clipboard.now member key v1',
} as const;
