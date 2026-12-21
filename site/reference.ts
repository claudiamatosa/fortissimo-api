import {
  astFromValue,
  buildSchema,
  type GraphQLArgument,
  type GraphQLEnumType,
  type GraphQLField,
  type GraphQLInputObjectType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLType,
  type GraphQLUnionType,
  isEnumType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  isScalarType,
  isUnionType,
  parse,
  print,
} from 'graphql';
import { createMarkdown, escapeHtml } from './markdown.ts';

/** The text of a description as HTML: `code` in backticks is shown as code, and HTML is shown as text. */
const describe = (text: string | null | undefined): string => {
  if (!text) return '';
  return `<p>${createMarkdown().parseInline(text.trim())}</p>`;
};

/** A type as written in the schema, such as `[Movement!]!`, with a link for each type that has a section. */
function typeHtml(type: GraphQLType): string {
  if (isNonNullType(type)) return `${typeHtml(type.ofType)}!`;
  if (isListType(type)) return `[${typeHtml(type.ofType)}]`;
  const name = (type as GraphQLNamedType).name;
  return isScalarType(type) && !type.astNode ? name : `<a href="#type-${name}">${name}</a>`;
}

const defaultOf = (argument: GraphQLArgument): string => {
  const { default: given } = argument;
  if (!given) return '';
  const literal = 'literal' in given ? given.literal : astFromValue(given.value, argument.type);
  return literal ? ` = ${escapeHtml(print(literal))}` : '';
};

const deprecation = (reason: string | null | undefined): string =>
  reason == null ? '' : `<p class="deprecated">Deprecated: ${escapeHtml(reason)}</p>`;

function argumentHtml(argument: GraphQLArgument): string {
  return `<li><code>${argument.name}</code>: <code class="type">${typeHtml(argument.type)}${defaultOf(argument)}</code>${describe(argument.description)}${deprecation(argument.deprecationReason)}</li>`;
}

function fieldHtml(owner: string, field: GraphQLField<unknown, unknown>): string {
  const signature = field.args.length > 0 ? `(${field.args.map((argument) => argument.name).join(', ')})` : '';
  return `<div class="member">
<h3 id="member-${owner}-${field.name}"><code>${field.name}</code>${signature ? `<span class="args">${escapeHtml(signature)}</span>` : ''}: <code class="type">${typeHtml(field.type)}</code></h3>
${describe(field.description)}${deprecation(field.deprecationReason)}${
  field.args.length > 0 ? `<ul class="arguments">${field.args.map(argumentHtml).join('')}</ul>` : ''
}
</div>`;
}

function inputFieldHtml(owner: string, field: { name: string; type: GraphQLType; description?: string | null }) {
  return `<div class="member"><h3 id="member-${owner}-${field.name}"><code>${field.name}</code>: <code class="type">${typeHtml(field.type)}</code></h3>${describe(field.description)}</div>`;
}

function enumHtml(type: GraphQLEnumType): string {
  return type
    .getValues()
    .map(
      (value) =>
        `<div class="member"><h3 id="member-${type.name}-${value.name}"><code>${value.name}</code></h3>${describe(value.description)}${deprecation(value.deprecationReason)}</div>`,
    )
    .join('\n');
}

const membersOf = (type: GraphQLNamedType): string => {
  if (isObjectType(type)) {
    return Object.values((type as GraphQLObjectType).getFields())
      .map((field) => fieldHtml(type.name, field))
      .join('\n');
  }
  if (isInputObjectType(type)) {
    return Object.values((type as GraphQLInputObjectType).getFields())
      .map((field) => inputFieldHtml(type.name, field))
      .join('\n');
  }
  if (isEnumType(type)) return enumHtml(type);
  if (isUnionType(type)) {
    return `<p class="members">One of: ${(type as GraphQLUnionType)
      .getTypes()
      .map((member) => `<a href="#type-${member.name}">${member.name}</a>`)
      .join(', ')}.</p>`;
  }
  return '';
};

const kindOf = (type: GraphQLNamedType): string => {
  if (isObjectType(type)) return 'type';
  if (isEnumType(type)) return 'enum';
  if (isUnionType(type)) return 'union';
  if (isInputObjectType(type)) return 'input';
  return 'scalar';
};

/**
 * The reference as HTML: one section for each type of the schema, in the order of the file, with every field,
 * argument and enum value and its description.
 */
export function renderReference(sdl: string): string {
  const schema = buildSchema(sdl);
  const names = parse(sdl)
    .definitions.map((definition) => ('name' in definition ? definition.name?.value : undefined))
    .filter((name): name is string => name !== undefined);
  return names
    .map((name) => {
      const type = schema.getType(name) as GraphQLNamedType;
      return `<section class="type">
<h2 id="type-${name}">${name} <span class="kind">${kindOf(type)}</span></h2>
${describe(type.description)}
${membersOf(type)}
</section>`;
    })
    .join('\n');
}
