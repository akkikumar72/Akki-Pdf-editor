const revisions = new WeakMap<Uint8Array, number>();
let nextRevision = 0;

/**
 * A React key per document revision (its bytes object). react-pdf swaps a
 * <Document>'s file in place and destroys the old PDF in the same commit, so
 * a <Page> that mounts or changes page in that commit asks the destroyed
 * document for its page and throws. Keying the <Document> by revision makes a
 * new file mount a fresh tree instead.
 */
export function revisionKey(bytes: Uint8Array) {
  let key = revisions.get(bytes);
  if (key === undefined) {
    key = nextRevision++;
    revisions.set(bytes, key);
  }
  return key;
}
