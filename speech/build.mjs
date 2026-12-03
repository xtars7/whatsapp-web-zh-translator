import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { cp, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const runtime = join(root, 'runtime');
const require = createRequire(import.meta.url);
const transformersDir = dirname(require.resolve('@huggingface/transformers'));
const resolveOrt = createRequire(join(transformersDir, 'transformers.node.mjs'));
const ortDist = dirname(resolveOrt.resolve('onnxruntime-web/wasm'));

await mkdir(runtime, { recursive: true });
await Promise.all([
  build({
    absWorkingDir: root,
    stdin: {
      contents: `export { env, pipeline, Tensor } from '@huggingface/transformers';`,
      resolveDir: root,
      sourcefile: 'speech-library.js'
    },
    alias: { 'onnxruntime-web': join(ortDist, 'ort.wasm.min.mjs') },
    outfile: join(runtime, 'asr.js'),
    platform: 'browser',
    format: 'esm',
    target: 'chrome116',
    bundle: true,
    legalComments: 'eof',
    minify: true
  }),
  build({
    absWorkingDir: root,
    stdin: {
      contents: `export { OggOpusDecoder } from 'ogg-opus-decoder';`,
      resolveDir: root,
      sourcefile: 'ogg-library.js'
    },
    outfile: join(runtime, 'opus.js'),
    platform: 'browser',
    format: 'esm',
    target: 'chrome116',
    bundle: true,
    legalComments: 'eof',
    minify: true
  }),
  cp(join(ortDist, 'ort-wasm-simd-threaded.mjs'), join(runtime, 'ort-wasm-simd-threaded.mjs')),
  cp(join(ortDist, 'ort-wasm-simd-threaded.wasm'), join(runtime, 'ort-wasm-simd-threaded.wasm')),
  cp(join(transformersDir, '..', 'LICENSE'), join(runtime, 'LICENSE-transformers.txt'))
]);

console.log('Local speech runtime assembled in speech/runtime.');
