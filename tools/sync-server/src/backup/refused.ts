/** Why no copy was made, sent or restored. A fixed word, so it can go in the log. */
export type CopyRefusal =
  | 'check_failed'
  | 'no_copy'
  | 'no_marker'
  | 'key_missing'
  | 'key_unsafe'
  | 'key_beside_copies'
  | 'other_key'
  | 'damaged'
  | 'read_back_differs'
  | 'target_exists';

/** The message is for the owner's screen: it says what to do, and may name a path. */
export class CopyRefusedError extends Error {
  constructor(
    readonly code: CopyRefusal,
    message: string,
  ) {
    super(message);
    this.name = 'CopyRefusedError';
  }
}
