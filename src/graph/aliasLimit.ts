import {
  type ASTVisitor,
  type FragmentDefinitionNode,
  GraphQLError,
  Kind,
  type SelectionSetNode,
  type ValidationContext,
} from 'graphql';

/** The most aliases of one field in one operation. */
export const MOST_ALIASES = 30;

/**
 * A validation rule: an operation with more than `MOST_ALIASES` aliases of one field is refused. Equal fields without
 * aliases are merged into one, so aliases are the only way to hold a field many times in one request, and each copy is in the
 * response: a request of 100 kB could otherwise hold thousands of copies of a MusicXML. The aliases are counted with
 * every fragment in place, so that a fragment that is used many times counts each time.
 */
export function aliasLimit(context: ValidationContext): ASTVisitor {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of context.getDocument().definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) fragments.set(definition.name.value, definition);
  }
  // The counts of each fragment, worked out once, so that fragments in fragments take no more than one pass each.
  const ofFragment = new Map<string, Map<string, number>>();

  /** Adds the counts of `more` to `into`. A count stops just over the limit, so that numbers stay small. */
  const add = (into: Map<string, number>, more: Map<string, number>) => {
    for (const [name, count] of more) into.set(name, Math.min(MOST_ALIASES + 1, (into.get(name) ?? 0) + count));
  };

  const countsOf = (set: SelectionSetNode | undefined): Map<string, number> => {
    const counts = new Map<string, number>();
    for (const selection of set?.selections ?? []) {
      if (selection.kind === Kind.FIELD) {
        const name = selection.name.value;
        if (selection.alias && selection.alias.value !== name) add(counts, new Map([[name, 1]]));
        add(counts, countsOf(selection.selectionSet));
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        add(counts, countsOf(selection.selectionSet));
      } else {
        add(counts, countsOfFragment(selection.name.value));
      }
    }
    return counts;
  };

  const countsOfFragment = (name: string): Map<string, number> => {
    const known = ofFragment.get(name);
    if (known) return known;
    // A fragment that uses itself counts nothing here; it is refused by the rule NoFragmentCycles.
    ofFragment.set(name, new Map());
    const counts = countsOf(fragments.get(name)?.selectionSet);
    ofFragment.set(name, counts);
    return counts;
  };

  return {
    OperationDefinition(operation) {
      for (const [name, count] of countsOf(operation.selectionSet)) {
        if (count <= MOST_ALIASES) continue;
        context.reportError(
          new GraphQLError(`The field "${name}" has more than ${MOST_ALIASES} aliases in this operation.`, {
            nodes: operation,
          }),
        );
      }
    },
  };
}
