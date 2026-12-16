import { defineConfig } from 'tsup'

const CLIENT_LOADER_BANNER = "window.__ModuleLoader__.load({id:'dsh-feishu-bridge',factory(require){var module={exports:{}};var exports=module.exports;"
const CLIENT_LOADER_FOOTER = 'return module.exports;}});'

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm'],
    target: 'node20',
    outDir: 'lib',
    clean: false,
    dts: false,
    sourcemap: true,
    splitting: false,
    external: [
      '@deepseek-ai/cordis',
      '@deepseek-ai/dsh-agent',
      '@deepseek-ai/dsh-llm',
      '@deepseek-ai/dsh-llm/message',
      '@deepseek-ai/dsh-session',
      '@deepseek-ai/dsh-storage-domain',
      '@deepseek-ai/dsh-user-approval',
      '@deepseek-ai/schemastery',
      '@larksuiteoapi/node-sdk',
      'zod',
    ],
  },
  {
    // DSH Client bundle: a classic loader script whose factory returns a
    // CommonJS module object (inject/apply). React is provided by the shared
    // module table and must stay external.
    entry: { client: 'src/client/index.tsx' },
    format: ['cjs'],
    platform: 'browser',
    target: 'es2022',
    outDir: 'lib',
    clean: false,
    dts: false,
    sourcemap: true,
    splitting: false,
    external: ['react', 'react/jsx-runtime', 'react-dom', 'react-dom/client'],
    banner: { js: CLIENT_LOADER_BANNER },
    footer: { js: CLIENT_LOADER_FOOTER },
    outExtension: () => ({ js: '.js' }),
    esbuildOptions(options) {
      options.jsx = 'automatic'
    },
  },
])
