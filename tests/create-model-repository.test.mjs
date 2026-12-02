import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmod, cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'eap-generator-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const common = join(root, 'common')
  await mkdir(common)
  for (const directory of ['scripts', 'templates'])
    await cp(join(source, directory), join(common, directory), { recursive: true })
  const git = (...args) => execFileSync('git', ['-C', common, ...args], { encoding: 'utf8' }).trim()
  git('init', '--initial-branch=main')
  git('add', '.')
  git('-c', 'user.name=Test', '-c', 'user.email=test@localhost', '-c', 'commit.gpgsign=false', 'commit', '-m', 'Fixture')
  const bin = join(root, 'bin'), temporary = join(root, 'tmp')
  await mkdir(bin)
  await mkdir(temporary)
  const docker = join(bin, 'docker')
  await writeFile(docker, `#!/usr/bin/env node
const fs = require('node:fs')
const path = require('node:path')
const args = process.argv.slice(2)
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(args) + '\\n')
if (args.includes('init-workspace')) {
  const mount = args[args.indexOf('--mount') + 1]
  const workspace = mount.match(/source=([^,]+)/)[1]
  fs.mkdirSync(path.join(workspace, '.git'))
  fs.mkdirSync(path.join(workspace, 'model'))
  fs.mkdirSync(path.join(workspace, 'agents/packs'), { recursive: true })
  fs.writeFileSync(path.join(workspace, 'agents/packs/core.md'), 'Core authoring guide\\n')
  fs.writeFileSync(path.join(workspace, 'platform.json'), '{}\\n')
  fs.writeFileSync(path.join(workspace, 'AGENTS.md'), 'Platform authoring guide\\n')
  fs.writeFileSync(path.join(workspace, 'model/workspace.c4'), 'model {}\\n')
  if (process.env.CONFLICT) fs.writeFileSync(path.join(workspace, '.env.example'), 'Platform-owned\\n')
  if (process.env.INCOMPATIBLE_IMAGE) fs.unlinkSync(path.join(workspace, 'AGENTS.md'))
  if (process.env.FAIL_BOOTSTRAP) process.exit(7)
}
if (args.includes('validate') && process.env.FAIL_VALIDATE) process.exit(8)
`)
  await chmod(docker, 0o755)
  const target = join(root, 'customer model')
  const log = join(root, 'docker.log')
  const run = (extra = {}) => spawnSync('bash', [
    join(common, 'scripts/create-model-repository.sh'), target, 'Example "Organisation" $HOME',
  ], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMPDIR: temporary,
      EAP_IMAGE: 'approved-image:test', DOCKER_LOG: log, ...extra },
  })
  return { root, common, target, temporary, log, run, git }
}

test('generates a clean workspace with pinned CI, hidden templates and preserved authoring guidance', async t => {
  const f = await fixture(t)
  const result = f.run({ EAP_PACKS: 'core,apm,technology' })
  assert.equal(result.status, 0, result.stderr)
  const git = (...args) => execFileSync('git', ['-C', f.target, ...args], { encoding: 'utf8' }).trim()
  assert.equal(git('branch', '--show-current'), 'architecture/workspace')
  assert.equal(git('status', '--porcelain'), '')
  assert.equal(git('rev-list', '--count', 'HEAD'), '1')
  assert.equal(await readFile(join(f.target, 'AGENTS.md'), 'utf8'), 'Platform authoring guide\n')
  assert.ok((await readdir(f.target)).includes('.env.example'))
  const manifest = JSON.parse(await readFile(join(f.target, 'package.json'), 'utf8'))
  const lock = JSON.parse(await readFile(join(f.target, 'package-lock.json'), 'utf8'))
  assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies)
  const workflow = await readFile(join(f.target, '.github/workflows/model.yml'), 'utf8')
  const ref = f.git('rev-parse', 'HEAD')
  assert.equal(workflow.split(`@${ref}`).length - 1, 2)
  assert.ok(!workflow.includes('__COMMON_REF__'))
  const calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  assert.equal(calls.length, 2)
  assert.equal(calls[0][calls[0].indexOf('--org') + 1], 'Example "Organisation" $HOME')
  assert.equal(calls[0][calls[0].indexOf('--packs') + 1], 'core,apm,technology')
  assert.ok(calls.every(call => call[call.indexOf('--network') + 1] === 'none'))
  assert.ok(calls[1].includes('--read-only'))
  assert.equal(calls[1][calls[1].indexOf('--mount') + 1].endsWith(',readonly'), true)
  await writeFile(join(f.target, '.env'), 'TOKEN_PEPPER=not-a-real-secret\n')
  await mkdir(join(f.target, 'dist'))
  await writeFile(join(f.target, 'dist/index.html'), '<html>Model data</html>')
  await mkdir(join(f.target, 'node_modules'))
  await writeFile(join(f.target, 'node_modules/local-cache'), 'Generated dependency')
  assert.equal(git('status', '--porcelain'), '')
  assert.deepEqual(await readdir(f.temporary), [])
})

test('generated local commands use only the native model and propagate CLI failures', async t => {
  const f = await fixture(t)
  const generated = f.run()
  assert.equal(generated.status, 0, generated.stderr)
  const bin = join(f.target, 'node_modules/.bin')
  await mkdir(bin, { recursive: true })
  const cli = join(bin, 'likec4')
  await writeFile(cli, `#!/usr/bin/env node
console.log(JSON.stringify(process.argv.slice(2)))
process.exit(Number(process.env.CLI_EXIT || 0))
`)
  await chmod(cli, 0o755)
  const expected = {
    validate: ['validate', './model'],
    build: ['build', './model', '-o', './dist'],
    dev: ['start', './model', '--listen', '127.0.0.1'],
    preview: ['preview', './model', '-o', './dist', '--listen', '127.0.0.1'],
  }
  for (const [script, args] of Object.entries(expected)) {
    const result = spawnSync('npm', ['run', '--silent', script], {
      cwd: f.target, encoding: 'utf8',
      env: { ...process.env, LIKEC4_WORKSPACE: '/not-the-baseline' },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.deepEqual(JSON.parse(result.stdout.trim()), args)
  }
  const failed = spawnSync('npm', ['run', '--silent', 'validate'], {
    cwd: f.target, encoding: 'utf8', env: { ...process.env, CLI_EXIT: '7' },
  })
  assert.equal(failed.status, 7)
})

test('refuses existing files, including hidden files, before invoking Docker', async t => {
  const f = await fixture(t)
  await mkdir(f.target)
  await writeFile(join(f.target, '.keep'), 'Do not change')
  const result = f.run()
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /new or empty directory/)
  assert.equal(await readFile(join(f.target, '.keep'), 'utf8'), 'Do not change')
  assert.deepEqual(await readdir(f.root), ['bin', 'common', 'customer model', 'tmp'])
})

test('refuses a symlink target without modifying its destination', async t => {
  const f = await fixture(t)
  const destination = join(f.root, 'destination')
  await mkdir(destination)
  await symlink(destination, f.target)
  assert.notEqual(f.run().status, 0)
  assert.deepEqual(await readdir(destination), [])
})

for (const failure of ['FAIL_BOOTSTRAP', 'FAIL_VALIDATE', 'CONFLICT', 'INCOMPATIBLE_IMAGE']) {
  test(`fails explicitly and leaves the target untouched on ${failure}`, async t => {
    const f = await fixture(t)
    const result = f.run({ [failure]: '1' })
    assert.notEqual(result.status, 0)
    if (failure === 'CONFLICT') assert.match(result.stderr, /conflicts with platform-generated file/)
    if (failure === 'INCOMPATIBLE_IMAGE') assert.match(result.stderr, /use a current approved release/)
    await assert.rejects(readdir(f.target), { code: 'ENOENT' })
    assert.deepEqual(await readdir(f.temporary), [])
  })
}
