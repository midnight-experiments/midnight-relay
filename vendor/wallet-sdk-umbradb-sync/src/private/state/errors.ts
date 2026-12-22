/** The typed errors of the state builders. */

/**
 * The state built does not have the root or the size the pass's manifest gave. Nothing is returned: a state with
 * another root makes proofs the chain refuses, and one of another size puts the wallet's next coins at wrong
 * positions.
 */
export class StateMismatchError extends Error {
  override readonly name = 'StateMismatchError';
  /** Which tree: `zswap-commitments`, `dust-commitments` or `dust-generations`. */
  readonly tree: 'zswap-commitments' | 'dust-commitments' | 'dust-generations';
  /** What differs. */
  readonly what: 'root' | 'size';
  readonly height: number;
  /** The manifest's value and the built state's, as decimal strings (a root as its field element). */
  readonly expected: string;
  readonly built: string;
  constructor(
    tree: StateMismatchError['tree'],
    what: StateMismatchError['what'],
    height: number,
    expected: bigint,
    built: bigint,
  ) {
    super(
      `the ${tree} tree built for height ${height} has ${what === 'root' ? 'root' : 'first free position'} ${built}, the manifest gives ${expected}`,
    );
    this.tree = tree;
    this.what = what;
    this.height = height;
    this.expected = expected.toString();
    this.built = built.toString();
  }
}
