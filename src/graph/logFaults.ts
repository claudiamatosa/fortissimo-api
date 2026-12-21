import type { ApolloServerPlugin } from '@apollo/server';
import { type GraphQLError, type GraphQLSchema, Kind, type OperationDefinitionNode } from 'graphql';
import { describeError, log } from '../log.ts';

/** The code that Apollo Server gives an error without a code: a fault of the server, not a wrong request. */
const FAULT = 'INTERNAL_SERVER_ERROR';

/**
 * The name in the schema of the field at the top of the operation where the error happened, or undefined. The path
 * starts with the key of the response, which a client can choose with an alias, so the name of the field is read from
 * the operation and kept only when the root type has a field of that name.
 */
function fieldOf(error: GraphQLError, operation: OperationDefinitionNode, schema: GraphQLSchema): string | undefined {
  const key = error.path?.[0];
  if (typeof key !== 'string') return undefined;
  const field = operation.selectionSet.selections.find(
    (selection) => selection.kind === Kind.FIELD && (selection.alias?.value ?? selection.name.value) === key,
  );
  if (field?.kind !== Kind.FIELD) return undefined;
  const name = field.name.value;
  return schema.getRootType(operation.operation)?.getFields()[name] ? name : undefined;
}

/**
 * Logs one line for each error of a GraphQL request over HTTP that is a fault of the server, which the response
 * carries as `INTERNAL_SERVER_ERROR` with the status 200. The line holds the kind of operation, the field of the
 * schema where it happened and the error as `describeError` gives it: never the query, the name that a client gave the
 * operation, an alias or the variables. A wrong request, which has a code, gets no line.
 */
export const logFaults = (): ApolloServerPlugin => ({
  async requestDidStart() {
    return {
      async didEncounterErrors({ errors, operation, schema }) {
        for (const error of errors) {
          const code = error.extensions?.code;
          if (code !== undefined && code !== FAULT) continue;
          const kind = operation ? ` ${operation.operation}` : '';
          const field = operation ? fieldOf(error, operation, schema) : undefined;
          const where = field ? ` in the field ${field}` : '';
          log(`A GraphQL${kind} ended with ${FAULT}${where}: ${describeError(error.originalError ?? error)}`);
        }
      },
    };
  },
});
