import type { ApolloServerPlugin } from '@apollo/server';
import {
  type ExecutionArgs,
  type GraphQLError,
  type GraphQLSchema,
  getOperationAST,
  Kind,
  type OperationDefinitionNode,
  parse,
} from 'graphql';
import type { ServerOptions } from 'graphql-ws';
import { describeError, log } from '../log.ts';

/** The code that Apollo Server gives an error without a code: a fault of the server, not a wrong request. */
const FAULT = 'INTERNAL_SERVER_ERROR';

/** An error without a code, or with the code of a fault: an error of a resolver, not of a wrong request. */
const isFault = (error: GraphQLError) => {
  const code = error.extensions?.code;
  return code === undefined || code === FAULT;
};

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
 * Logs one line for the faults among the errors of one result, if there are any: the kind of operation, the number of
 * faults when there are several, the field of the schema of the first one, and the first one as `describeError` gives
 * it. Never the query, the name that a client gave the operation, an alias or the variables.
 */
function logFaultsOf(
  errors: readonly GraphQLError[],
  operation: OperationDefinitionNode | undefined | null,
  schema: GraphQLSchema | undefined,
  over = '',
): void {
  const faults = errors.filter(isFault);
  const [first] = faults;
  if (!first) return;
  const kind = operation ? ` ${operation.operation}` : '';
  const field = operation && schema ? fieldOf(first, operation, schema) : undefined;
  const where = field ? ` in the field ${field}` : '';
  const ended = faults.length === 1 ? FAULT : `${faults.length} errors ${FAULT}, the first`;
  log(`A GraphQL${kind}${over} ended with ${ended}${where}: ${describeError(first.cause ?? first)}`);
}

/**
 * Logs one line for each GraphQL request over HTTP with errors that are faults of the server, which the response
 * carries as `INTERNAL_SERVER_ERROR` with the status 200 (see `logFaultsOf`). A wrong request, which has a code, gets no
 * line.
 */
export const logFaults = (): ApolloServerPlugin => ({
  async requestDidStart() {
    return {
      async didEncounterErrors({ errors, operation, schema }) {
        logFaultsOf(errors, operation, schema);
      },
    };
  },
});

/** The operation of a request over the socket, parsed again from the text; undefined if it does not parse. */
function operationOf(query: string, operationName?: string | null): OperationDefinitionNode | undefined {
  try {
    return getOperationAST(parse(query), operationName) ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The hooks of graphql-ws that log the faults of operations over the socket as `logFaults` does over HTTP: one line for
 * each result with faults (each event of a subscription is a result), and one for a stream of a subscription that
 * fails. The errors of a wrong request (one that does not parse or is not valid) have no cause, and get no line.
 */
export const socketFaults = (): Pick<ServerOptions, 'onNext' | 'onError'> => ({
  onNext(_ctx, _id, _payload, args: ExecutionArgs, result) {
    if (!result.errors) return;
    const operation = getOperationAST(args.document, args.operationName);
    logFaultsOf(result.errors, operation, args.schema, ' over the socket');
  },
  onError(_ctx, _id, payload, errors) {
    const faults = errors.filter((error) => error.cause !== undefined);
    if (faults.length === 0) return;
    const operation = typeof payload.query === 'string' ? operationOf(payload.query, payload.operationName) : undefined;
    logFaultsOf(faults, operation, undefined, ' over the socket');
  },
});
