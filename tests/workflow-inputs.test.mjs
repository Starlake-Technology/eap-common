import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const image = `ghcr.io/starlake-technology/eap@sha256:${'a'.repeat(64)}`

for (const workflow of ['validate-model', 'verify-model']) {
  test(`${workflow} enforces image pinning and workspace confinement before registry login`, async t => {
    const yaml = await readFile(new URL(`../.github/workflows/${workflow}.yml`, import.meta.url), 'utf8')
    const script = yaml.match(/        run: \|\n([\s\S]*?)(?=      - name: Authenticate)/)?.[1]
      ?.split('\n').map(line => line.replace(/^          /, '')).join('\n')
    assert.ok(script, 'Missing input check script')
    const temporary = await mkdtemp(`${tmpdir()}/eap-input-test-`)
    t.after(() => rm(temporary, { recursive: true, force: true }))
    const root = await realpath(temporary)
    const checkout = `${root}/checkout`
    await mkdir(`${checkout}/nested model`, { recursive: true })
    await mkdir(`${root}/outside`)
    await writeFile(`${checkout}/nested model/platform.json`, '{}')
    await writeFile(`${root}/outside/platform.json`, '{}')
    await symlink(`${root}/outside`, `${checkout}/escaped`)
    const run = (workspace, selectedImage = image) => spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_WORKSPACE: checkout, INPUT_WORKSPACE: workspace,
        IMAGE: selectedImage, GITHUB_OUTPUT: `${root}/output` },
    })
    const success = run('nested model')
    assert.equal(success.status, 0, success.stderr)
    assert.equal(await readFile(`${root}/output`, 'utf8'), `workspace=${checkout}/nested model\n`)
    for (const workspace of ['../outside', 'escaped', root, 'missing', '.']) {
      const result = run(workspace)
      assert.notEqual(result.status, 0, `Unexpectedly accepted ${workspace}`)
    }
    for (const invalidImage of ['ghcr.io/starlake-technology/eap:latest', '', image + '\nextra',
      image.replace('starlake-technology', 'another-owner')]) {
      const result = run('nested model', invalidImage)
      assert.notEqual(result.status, 0)
      assert.match(result.stderr, /approved.*sha256/)
    }
  })
}
