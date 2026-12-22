// Exercise a packed plugin against stock DSH in a disposable profile.
// No sibling checkout, user sessions, model credentials or real tasks.
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import { createRequire } from 'node:module'
import { admits } from './dsh-range.mjs'

const exec = promisify(execFile)
const plugin = resolve(import.meta.dirname, '..')
const manifestRoot = resolve(process.env.DSH_TEST_ROOT || plugin, 'package.json')
const hostRequire = createRequire(manifestRoot)
const { startMockLlmServer } = await import(hostRequire.resolve('@deepseek-ai/dsh-llm-mock-server'))
const { chromium } = hostRequire('playwright')
const host = resolve(manifestRoot, '../node_modules/@deepseek-ai/dsh')
const cli = join(host, 'lib/bin.js')
const manifest = JSON.parse(await readFile(join(plugin, 'package.json')))
const version = JSON.parse(await readFile(join(host, 'package.json'))).version
assert.ok(admits(manifest.engines.dsh, version), `DSH ${version} is outside engines.dsh ${manifest.engines.dsh}`)
const root = await mkdtemp(join(tmpdir(), 'dsh-stock-'))
const cwd = join(root, 'project')
const key = 'local-test-only'
const reply = 'Synthetic stock answer 834'
let mock, server, browser
let stage = 'setup'

try {
  await mkdir(cwd)
  mock = await startMockLlmServer({
    sequence: ['reasoning_success'], repeatLast: true, apiKey: key,
    reasoningText: 'Synthetic reasoning', successText: reply,
  })
  assert.equal(new URL(mock.baseURL).hostname, '127.0.0.1')
  const env = {
    HOME: root, TMPDIR: root, PATH: process.env.PATH, LANG: 'en_US.UTF-8', CI: '1',
    DSH_HOME: join(root, '.dsh'), DSH_TELEMETRY_DISABLED: '1',
    DEEPSEEK_BASE_URL: mock.baseURL, DEEPSEEK_API_KEY: key,
  }
  const run = (...args) => exec(process.execPath, [cli, ...args], { cwd, env, timeout: 60_000 })
  stage = 'pack and install'
  const packed = await exec('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', root], {
    cwd: plugin, env, timeout: 30_000,
  })
  const [{ filename }] = JSON.parse(packed.stdout)
  await run('plugin', '--profile', 'web', 'add', join(root, filename), '--ignore-scripts')
  stage = 'synthetic task'
  const seed = await run('headless', 'Synthetic stock question 834')
  assert.ok(seed.stdout.includes(reply))
  const overlay = join(root, 'offline.yml')
  await writeFile(overlay, [
    '- id: session-log-deepseek', '  config: {enabled: false}',
    '- id: ui-plugin-manager', '  config: {registryProbeEnabled: false}',
    '- id: session-telemetry-otel', '  disabled: true', '',
  ].join('\n'))
  stage = 'loopback web server'
  server = spawn(process.execPath, [
    cli, '--profile', 'web', '--patch', overlay, '--no-open', '--port', '0', '--host', '127.0.0.1',
  ], { cwd, env })
  let output = ''
  // DSH prints a private login URL on startup. Never forward logs to CI.
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', chunk => { output = (output + chunk).slice(-16_384) })
  }
  let url
  for (let i = 0; i < 300 && server.exitCode === null; i++) {
    url = output.match(/dsh web: (http:\/\/127\.0\.0\.1:\d+\/\S*)/)?.[1]
    if (url) break
    await sleep(200)
  }
  assert.ok(url)
  stage = 'browser startup'
  browser = await chromium.launch()
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 1000 } })
  page.setDefaultTimeout(12_000)
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin
    ? route.continue() : route.abort())
  await page.goto(url, { waitUntil: 'domcontentloaded' })
  const by = (role, name) => page.getByRole(role, { name, exact: true })
  const button = name => by('button', name)
  const press = key => page.keyboard.press(key)
  const focused = locator => locator.evaluate(el => el === document.activeElement)
  async function tabTo(locator) {
    await locator.waitFor()
    for (let i = 0; i < 80; i++) {
      if (await focused(locator)) return
      await press('Tab')
    }
    assert.fail('Unreachable by Tab')
  }

  stage = 'first run'
  for (const name of ['Continue', 'Configure later']) {
    const prompt = button(name)
    await prompt.waitFor({ timeout: 4000 }).catch(() => {})
    if (await prompt.isVisible()) await prompt.press('Enter')
  }
  stage = 'open the synthetic conversation'
  const session = page.getByText(/Synthetic stock (question|answer)/).first()
  await session.waitFor()
  await session.click()
  await page.getByText("Synthetic stock question 834", { exact: true }).first().waitFor()
  stage = 'portal tab'
  const tab = by('tab', '7D7D')
  await tabTo(tab)
  await press('Enter')
  const region = by('region', '7d7d 游戏门户')
  await region.waitFor()
  const card = region.locator('.d7d7-card').first()
  stage = 'launch game and return focus'
  await card.waitFor()
  await tabTo(card)
  await press('Enter')
  const back = button('返回游戏列表')
  await back.waitFor()
  assert.ok(await focused(back))
  assert.ok(!(await region.locator('iframe').getAttribute('sandbox')).includes('allow-same-origin'))
  await press('Escape')
  await back.waitFor({ state: 'hidden' })
  assert.ok(await focused(card))
  stage = 'uninstall'
  await browser.close()
  const closed = once(server, 'close')
  server.kill('SIGTERM')
  await Promise.race([closed, sleep(6000, undefined, { ref: false }).then(() => { throw new Error('Shutdown timed out') })])
  await run('plugin', '--profile', 'web', 'remove', manifest.name)
  const removed = JSON.parse(await readFile(join(root, '.dsh/profiles/web/package.json')))
  assert(!removed.dsh?.profile?.bundles?.includes(manifest.name))
  assert(!removed.dependencies?.[manifest.name])
  console.log(`PASS stock DSH ${version} + ${manifest.name}@${manifest.version} install, keyboard interaction and removal`)
} catch {
  console.error(`FAIL stock DSH ${version} during ${stage}`)
  process.exitCode = 1
} finally {
  await browser?.close().catch(() => {})
  if (server && server.exitCode === null && server.signalCode === null) {
    server.kill('SIGTERM')
    await Promise.race([once(server, 'close'), sleep(3000, undefined, { ref: false })])
    if (server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
  }
  await mock?.close()
  await rm(root, { recursive: true, force: true, maxRetries: 4 })
}
