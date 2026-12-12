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

async function buildExtension() {
  const zip = new JSZip()
  const packageFiles = [
    'extension.json', 'iframe/style.css', 'iframe/hdmi.html', 'iframe/signals.html', 'iframe/ai-models.html', 'README.md', 'CHANGELOG.md', 'AGENTS.md',
    'src/index.js', 'src/pcb-board.mjs', 'src/microstrip.mjs',
    'src/hdmi-layout.mjs', 'src/hdmi-channel.mjs', 'src/hdmi-app.mjs', 'src/hdmi-mode.mjs',
    'src/signal-layout.mjs', 'src/signal-channel.mjs', 'src/signal-app.mjs', 'src/signal-modes.mjs', 'src/signal-nets.mjs',
    'src/signal-route.mjs', 'src/signal-components.mjs', 'src/channel-discontinuities.mjs',
    'src/signal-identification.mjs',
    'src/ai-models.mjs', 'src/ai-models-app.mjs',
    'cli/eda-tools.mjs', 'cli/codex-bridge.mjs', 'cli/codex-recognition.mjs',
    'test/signal-identification.test.mjs', 'test/channel-model.test.mjs', 'test/codex-bridge.test.mjs',
    'package.json', 'package-lock.json', 'build.mjs',
  ]
  for (const path of packageFiles) {
    zip.file(path, await readFile(new URL(path, projectDirectory)))
  }
  const [page, hdmiFragment] = await Promise.all(['iframe/signals.html', 'iframe/hdmi.html'].map(path =>
    readFile(new URL(path, projectDirectory), 'utf8')))
  const marker = '<!-- HDMI_CONTROLS -->'
  if (!page.includes(marker)) throw new Error('高速信号面板缺少 HDMI 控件位置。')
  zip.file('iframe/screening.html', page.replace(marker, () => hdmiFragment.trim()))

  for (const [entry, output, globalName] of [
    ['src/index.js', 'dist/index.js', 'edaEsbuildExportName'],
    ['src/signal-app.mjs', 'iframe/signals.js', undefined],
    ['src/ai-models-app.mjs', 'iframe/ai-models.js', undefined],
  ]) {
    zip.file(output, await bundleProject(entry, globalName))
  }

  const outputDirectory = new URL('插件输出目录/', projectDirectory)
  await mkdir(outputDirectory, { recursive: true })
  const path = new URL(manifest.name + '_v' + manifest.version + '.eext', outputDirectory)
  await writeFile(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }))
  console.log(fileURLToPath(path))
}

if (!process.argv.includes('--cli-only')) await buildExtension()

const cliBundle = await bundleProject('cli/eda-tools.mjs', 'pcbSignalCli', {
  js: 'return await pcbSignalCli.run(eda, __CLI__.args || { operation: "pairs" });',
})

const cliDirectory = new URL('dist/', projectDirectory)
await mkdir(cliDirectory, { recursive: true })
const cliPath = new URL('pcb-signal-cli.js', cliDirectory)
await writeFile(cliPath, cliBundle)
console.log(fileURLToPath(cliPath))
