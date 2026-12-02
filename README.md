# Starlake EAP common

Public customer repository templates and reusable GitHub Actions workflows.
No platform source, customer models, credentials or container images are stored
here. The platform image remains private and requires a Starlake entitlement.

## Create a customer model repository

Requirements: Git, Bash, Docker, an approved EAP image and registry read access.
Use a private repository for your architecture data.

1. Authenticate to GHCR using the deployment account supplied by Starlake:

   ```sh
   docker login ghcr.io --username YOUR_MACHINE_ACCOUNT --password-stdin \
     < /secure/eap/ghcr-read-token
   export EAP_IMAGE='ghcr.io/starlake-technology/eap@sha256:SUPPLIED_RELEASE_DIGEST'
   ```

2. Clone this repository, check out a reviewed release commit, and generate a
   workspace in a **new, empty directory**:

   ```sh
   git clone https://github.com/Starlake-Technology/eap-common.git
   cd eap-common
   # git checkout <reviewed release commit>
   bash scripts/create-model-repository.sh ../customer-model 'Example Organisation'
   ```

   The platform's `init-workspace` tool installs `core,apm` by default. Set
   `EAP_PACKS=core,apm,capabilities,technology` before generating to select more
   packs; dependencies are resolved by the platform. This creates a minimal
   organisation landscape, **not** demonstration data. Bootstrap and all six
   validators must succeed before the new repository is created.

3. Follow the generated [customer README](templates/model-repository/README.md)
   to configure CI, push `architecture/workspace` to an empty private GitHub
   repository, and configure OIDC before starting the service.

The generator preserves the platform's authoring guides, creates a single
initial commit, and pins workflow calls to the exact common-repository commit
used to generate them. It refuses to overwrite an existing workspace. Review
the generated files before pushing. Commit signing is left to your Git policy.
The common repository itself is a library, not a GitHub "Use this template"
repository: generating the starter avoids copying its maintenance code.

## Standalone model tooling

The starter includes a private [package.json](templates/model-repository/package.json)
and lockfile with the public LikeC4 CLI pinned to the platform-compatible version.
From a generated model repository, Node.js >=22.23.3 and `npm ci` are sufficient
to run `npm run validate`, `npm run build`, `npm run dev` (live reload), and
`npm run preview` (the static build). No EAP image, licence, platform source or
private registry access is needed for these commands.

For an existing model repository, copy `package.json` and `package-lock.json`
from `templates/model-repository/`, merge its `.gitignore` entries, and follow
the [standalone development guide](templates/model-repository/README.md#standalone-likec4-development).
The scripts load `model/` only, leaving scenario overlays out of the baseline.
Keep full EAP validation and runtime verification: native LikeC4 validation
does not replace the platform's six validators.

## Reusable workflows

| Workflow | Purpose |
| --- | --- |
| [`validate-model.yml`](.github/workflows/validate-model.yml) | Native model, governance, scenarios, metamodel, queries and feature/pack reference validation (`npm run validate`). |
| [`verify-model.yml`](.github/workflows/verify-model.yml) | Actual container startup/frontend rebuild, ready health response, model/native APIs, frontend and restart persistence. |

Both use fresh GitHub-hosted Ubuntu runners, check out the **caller** repository
without persisted Git credentials, and mount its workspace read-only. They never
check out platform source or upload the model as an artifact. Validation and the
runtime have no network access; smoke-test probes run inside the container.
The development-auth smoke instance has no published ports and is destroyed
with its disposable data volume, even on failure. It is not a production
authentication, licence, backup or Git-sync acceptance test.

### Caller contract

```yaml
name: Model checks
on: [push, pull_request, workflow_dispatch]
permissions:
  contents: read
  packages: read
jobs:
  validate:
    uses: Starlake-Technology/eap-common/.github/workflows/validate-model.yml@FULL_COMMIT_SHA
    with:
      image: ${{ vars.EAP_IMAGE }}
  verify:
    needs: validate
    uses: Starlake-Technology/eap-common/.github/workflows/verify-model.yml@FULL_COMMIT_SHA
    with:
      image: ${{ vars.EAP_IMAGE }}
```

Inputs shared by both workflows:

- `image` (**required**): `ghcr.io/starlake-technology/eap@sha256:<64 hex digits>`.
  Mutable tags are rejected; upgrade the image deliberately.
- `workspace` (default `.`): directory inside the caller checkout, containing
  `platform.json`. Absolute paths and paths escaping the checkout are rejected.
- `registry-username` (default `github.actor`): used for registry login.

Optional secret: `registry-token`. Without it, the caller's `GITHUB_TOKEN` is
used. Starlake must grant the caller repository **Read** access in the private
GHCR package's **Manage Actions access** settings. `packages: read` alone does
not grant cross-repository package access. No access to the private platform
source repository is needed.

For customers outside the package-owning organisation, Starlake supplies a
machine account with package read access. Store its PAT (classic,
`read:packages`, SSO-authorised if required) as repository secret
`EAP_REGISTRY_TOKEN` and its username as variable `EAP_REGISTRY_USERNAME`, then
add to **each** job:

```yaml
with:
  image: ${{ vars.EAP_IMAGE }}
  registry-username: ${{ vars.EAP_REGISTRY_USERNAME }}
secrets:
  registry-token: ${{ secrets.EAP_REGISTRY_TOKEN }}
```

Do not use `secrets: inherit`. Never place registry credentials in variables,
model files, image URLs or logs. Fork PRs and Dependabot do not receive ordinary
repository secrets and cannot normally read the private package. Review such
changes, then validate them on a trusted branch using your normal approval
policy; never use `pull_request_target` to run untrusted model changes with
secrets. Check failures are blocking, not silently skipped.

The validator reports structural/reference failures and exits nonzero. Existing
platform warnings and intentional governance findings are not automatically
promoted to errors. Runtime failures include container logs in the private
caller's job log; treat those logs as model data.

## Maintenance and upgrades

Pin workflow calls to full commit SHAs and images to release digests. Review
both upgrades together against a non-production workspace. Consumer calls do
not track `main` automatically. Keep the two workflows on the same common SHA.
Choose the successful `validate` and `verify` jobs as required branch checks
only after the first run. Preserve reviewed merge history on the platform's
`architecture/workspace` branch; do not force-push runtime history.

Run the dependency-free generator tests with:

```sh
node --test tests/*.test.mjs
```

The maintenance workflow also checks the workflow YAML with actionlint.
Before a release, generate and validate a real empty workspace using the
approved image, and run both reusable workflows from a private consumer.
