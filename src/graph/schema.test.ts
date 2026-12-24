import { readdirSync } from 'node:fs';
import { SHEET_STEPS, STEPS } from '@claudiamatosa/fortissimo-core/engine/types';
import type { Difficulty } from '@claudiamatosa/fortissimo-core/score/types';
import { buildSchema, getNamedType, isEnumType, isInputObjectType, isInterfaceType, isObjectType } from 'graphql';
import { describe, expect, it } from 'vitest';
import { fromEnumName, SCHEMA_FILES, SERVER_REASONS, toEnumName, typeDefs } from './schema.ts';

const schema = buildSchema(typeDefs);

function enumValues(name: string): string[] {
  const type = getNamedType(schema.getType(name));
  if (!isEnumType(type)) throw new Error(`${name} is not an enum`);
  return type.getValues().map((value) => value.name);
}

function undescribedPaths(): string[] {
  const missing: string[] = [];
  const check = (path: string, description: string | null | undefined) => {
    if (!description?.trim()) missing.push(path);
  };
  for (const type of Object.values(schema.getTypeMap())) {
    if (type.name.startsWith('__')) continue;
    if (!type.astNode) continue; // built-in scalars
    check(type.name, type.description);
    if (isEnumType(type)) {
      for (const value of type.getValues()) check(`${type.name}.${value.name}`, value.description);
    }
    if (isObjectType(type) || isInterfaceType(type) || isInputObjectType(type)) {
      for (const field of Object.values(type.getFields())) {
        check(`${type.name}.${field.name}`, field.description);
        if ('args' in field) {
          for (const arg of field.args) check(`${type.name}.${field.name}(${arg.name})`, arg.description);
        }
      }
    }
  }
  return missing;
}

describe('the schema', () => {
  it('describes every type, field, argument and enum value', () => {
    expect(undescribedPaths()).toEqual([]);
  });

  it('has the failure reasons of fortissimo-core that can happen on a server', () => {
    expect(enumValues('FailureReason')).toEqual(SERVER_REASONS.map(toEnumName));
  });

  it('has the steps of fortissimo-core', () => {
    expect(enumValues('Step')).toEqual([...STEPS, ...SHEET_STEPS].map(toEnumName));
  });

  it('has the levels of fortissimo-core', () => {
    const levels: Difficulty[] = ['Beginner', 'Intermediate', 'Expert'];
    expect(enumValues('Level')).toEqual(levels.map(toEnumName));
  });

  it('has the job states of the jobs module', () => {
    expect(enumValues('JobState')).toEqual(['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'CANCELLED']);
  });

  it('is read from every file in the schema folder', () => {
    const files = readdirSync(new URL('../../schema', import.meta.url));
    expect([...SCHEMA_FILES].sort()).toEqual(files.sort());
  });
});

describe('enum names', () => {
  it('turns reasons into enum names and back', () => {
    expect(toEnumName('no-melody')).toBe('NO_MELODY');
    expect(toEnumName('reading-download')).toBe('READING_DOWNLOAD');
    expect(toEnumName('failed')).toBe('FAILED');
    for (const reason of SERVER_REASONS) expect(fromEnumName(SERVER_REASONS, toEnumName(reason))).toBe(reason);
  });

  it('turns steps into enum names and back', () => {
    const steps = [...STEPS, ...SHEET_STEPS];
    expect(toEnumName('readingTools')).toBe('READING_TOOLS');
    expect(toEnumName('tools')).toBe('TOOLS');
    for (const step of steps) expect(fromEnumName(steps, toEnumName(step))).toBe(step);
  });

  it('turns levels into enum names and back', () => {
    const levels: Difficulty[] = ['Beginner', 'Intermediate', 'Expert'];
    expect(toEnumName('Beginner')).toBe('BEGINNER');
    for (const level of levels) expect(fromEnumName(levels, toEnumName(level))).toBe(level);
  });

  it('gives undefined for a name that no value has', () => {
    expect(fromEnumName(SERVER_REASONS, 'NOT_A_REASON')).toBeUndefined();
    expect(fromEnumName(SERVER_REASONS, 'no-melody')).toBeUndefined();
  });
});
