import type { CodegenConfig } from '@graphql-codegen/cli';

const config: CodegenConfig = {
  schema: 'src/graph/schema/*.graphql',
  generates: {
    'src/graph/generated.ts': {
      plugins: ['typescript', 'typescript-resolvers'],
      config: {
        // Resolvers return the names of the enum values as strings.
        enumsAsTypes: true,
        useTypeImports: true,
        emitLegacyCommonJSImports: false,
        importExtension: '.ts',
        mapperTypeSuffix: 'Model',
        mappers: {
          Job: '../jobs/types.ts#Job',
          SheetScore: '../jobs/types.ts#SheetResult',
          RecordingScore: '../jobs/types.ts#StoredRecordingResult',
        },
      },
    },
  },
};

export default config;
