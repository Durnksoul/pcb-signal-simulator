import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import JSZip from 'jszip'

const projectDirectory = new URL('.', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('extension.json', projectDirectory), 'utf8'))
const validCategories = ['Schematic', 'Symbol', 'PCB', 'Footprint', 'Panel', 'Library', 'Project', 'Other']
const categories = [manifest.categories].flat()
if (!categories.length || categories.some(category => !validCategories.includes(category))) {
  throw new Error('extension.json 的 categories 必须使用嘉立创 EDA 官方分类。')
}
if (!Array.isArray(manifest.keywords) || manifest.keywords.some(keyword => typeof keyword !== 'string' || !keyword.trim())) {
  throw new Error('extension.json 必须包含字符串数组 keywords，否则嘉立创 EDA 扩展管理器可能打不开。')
}
if (typeof manifest.uuid !== 'string' || !/^[a-z0-9]{32}$/.test(manifest.uuid) ||
    manifest.uuid === '00000000000000000000000000000000' || manifest.uuid.startsWith('builtin')) {
  throw new Error('extension.json 的 uuid 必须是 32 位小写字母或数字，且不能使用保留值。')
}

const zip = new JSZip()
const packageFiles = [
  'extension.json', 'iframe/index.html', 'iframe/style.css', 'iframe/impedance.html', 'iframe/hdmi.html', 'iframe/ai-models.html', 'README.md',
  'src/index.js', 'src/detect.mjs', 'src/pcb.mjs', 'src/app.mjs',
  'src/impedance.mjs', 'src/impedance-app.mjs',
  'src/hdmi-layout.mjs', 'src/hdmi-channel.mjs', 'src/hdmi-app.mjs',
  'src/ai-models.mjs', 'src/ai-models-app.mjs',
  'cli/eda-tools.mjs',
  'package.json', 'package-lock.json', 'build.mjs',
]
for (const path of packageFiles) zip.file(path, await readFile(new URL(path, projectDirectory)))

async function bundleProject(entry, globalName, footer) {
  const result = await build({
    absWorkingDir: fileURLToPath(projectDirectory),
    stdin: { contents: await readFile(new URL(entry, projectDirectory), 'utf8'), sourcefile: entry },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    globalName,
    footer,
    define: { __EXTENSION_VERSION__: JSON.stringify(manifest.version) },
    plugins: [{
      name: 'project-source',
      setup(builder) {
        builder.onResolve({ filter: /^\.\.?\// }, args => ({
          path: posix.join(posix.dirname(args.importer || entry), args.path),
          namespace: 'project-source',
        }))
        builder.onLoad({ filter: /.*/, namespace: 'project-source' }, async args => ({
          contents: await readFile(new URL(args.path, projectDirectory), 'utf8'),
        }))
      },
    }],
  })
  return result.outputFiles[0].contents
}

for (const [entry, output, globalName] of [
  ['src/index.js', 'dist/index.js', 'edaEsbuildExportName'],
  ['src/app.mjs', 'iframe/app.js', undefined],
  ['src/impedance-app.mjs', 'iframe/impedance.js', undefined],
  ['src/hdmi-app.mjs', 'iframe/hdmi.js', undefined],
  ['src/ai-models-app.mjs', 'iframe/ai-models.js', undefined],
]) {
  zip.file(output, await bundleProject(entry, globalName))
}

const cliBundle = await bundleProject('cli/eda-tools.mjs', 'pcbSignalCli', {
  js: 'return await pcbSignalCli.run(eda, __CLI__.args || { operation: "pairs" });',
})

const outputDirectory = new URL('插件输出目录/', projectDirectory)
const cliDirectory = new URL('dist/', projectDirectory)
await Promise.all([mkdir(outputDirectory, { recursive: true }), mkdir(cliDirectory, { recursive: true })])
const path = new URL(manifest.name + '_v' + manifest.version + '.eext', outputDirectory)
await writeFile(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
console.log(fileURLToPath(path))

const cliPath = new URL('pcb-signal-cli.js', cliDirectory)
await writeFile(cliPath, cliBundle)
console.log(fileURLToPath(cliPath))
