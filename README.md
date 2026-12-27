# Deploy to Zinn Digital

Deploy your app to [Zinn Deploy](https://zinndigital.com/container-hosting) container hosting from a GitHub
Actions workflow. Push to your branch and the action uploads your code, builds it, rolls out the
new release and tells you the live address. It fails the job if the build or the rollout fails.

It deploys one of three things:

- **a folder** of your repository (the default): uploaded and built, no Dockerfile needed
  (`zinn:auto` detects Node, Python, PHP, Ruby, Go, static sites and more);
- **a public git repository** (`git-url`), built by Zinn Deploy;
- **a container image** you built yourself (`image`), for example from `ghcr.io`.

## Quick start

1. In your Zinn Digital dashboard, open **Settings → API keys** and create a key with the
   **hosting.deploy.manage** and **sites.view** permissions.
2. In your GitHub repository, open **Settings → Secrets and variables → Actions** and add it as
   a secret named `ZINN_DEPLOY_TOKEN`.
3. Add `.github/workflows/deploy.yml`:

```yaml
name: Deploy
on:
  push:
    branches: [main]

jobs:
  deploy:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - id: zinn
        uses: Zinn-Digital/deploy-action@v1
        with:
          token: ${{ secrets.ZINN_DEPLOY_TOKEN }}
          app: my-app
      - run: echo "Live at ${{ steps.zinn.outputs.url }}"
```

If `my-app` does not exist yet, the first folder deploy creates it on the free plan.

A folder deploy uploads what git would commit: files your `.gitignore` excludes, and the lines of
a `.zinnignore`, are left out. A file the workflow generates must not be ignored, or it is not
uploaded.

## Deploy an image you built

```yaml
- uses: Zinn-Digital/deploy-action@v1
  with:
    token: ${{ secrets.ZINN_DEPLOY_TOKEN }}
    app: my-app
    image: ghcr.io/${{ github.repository }}:${{ github.sha }}
```

The image must be public on a known registry (Docker Hub, ghcr.io, quay.io, gcr.io,
public.ecr.aws, mcr.microsoft.com, registry.gitlab.com), or given by digest. Zinn Deploy pins the
tag to its digest, so every release names exactly the bytes it runs and a rollback is exact.

## Inputs

| Input             | Required                  | Default     | What it does                                                                                                           |
| ----------------- | ------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------- |
| `token`           | yes                       |             | A Zinn Digital API key with `hosting.deploy.manage` (and `sites.view`). Always pass it from a secret.                  |
| `app`             | with `image` or `git-url` |             | The app, by name or id. For a folder deploy it defaults to the folder's `.zinn/app.json` link, then the folder's name. |
| `path`            | no                        | `.`         | The folder to upload and build.                                                                                        |
| `image`           | no                        |             | Deploy this image instead of building.                                                                                 |
| `git-url`         | no                        |             | Build this public git repository instead of uploading a folder.                                                        |
| `git-ref`         | no                        |             | Branch, tag or commit to build with `git-url`.                                                                         |
| `dockerfile`      | no                        | `zinn:auto` | A Dockerfile path, or `zinn:auto` to detect the stack.                                                                 |
| `org`             | no                        |             | The organisation id, when the key reaches more than one (an agency key with sub-accounts).                             |
| `wait`            | no                        | `true`      | Wait for the build and the rollout, and fail the step if they fail. `false` returns once the build is queued.          |
| `timeout-minutes` | no                        | `20`        | How long to wait.                                                                                                      |
| `api-url`         | no                        |             | The API base URL. Leave empty.                                                                                         |
| `cli-version`     | no                        | pinned      | The [zinnector](https://www.npmjs.com/package/zinnector) CLI version the action runs.                                  |

## Outputs

| Output    | What it is                                                                          |
| --------- | ----------------------------------------------------------------------------------- |
| `app-id`  | The id of the app that was deployed.                                                |
| `url`     | The live address: the first custom domain, else the app's `zinndeploy.app` address. |
| `status`  | The app's status after the deploy (`running`, `sleeping`, `failed`, ...).           |
| `release` | The release number now live.                                                        |

## How it decides a deploy worked

The step passes only when the **new** release's own containers are ready (or the app sleeps, on a
plan that sleeps when idle). A new release that does not start fails the step with the reason, even
though the release before it goes on serving your visitors. If the build fails, the job log shows the build's last lines and the step fails. If
the rollout is still on the old release when `timeout-minutes` runs out, the step fails rather
than reporting the old release as a success.

## Security

- The token reaches the CLI only through an environment variable, never the command line, and is
  never printed. GitHub masks it in logs because it comes from a secret.
- Give the key only `hosting.deploy.manage` and `sites.view`. Revoke it in the dashboard at any
  time; the next run fails with a clear message.
- The action pins its own dependencies (`actions/setup-node` by commit, the CLI by version).

## Help

- Knowledge base: <https://zinndigital.com/kb/deploy-with-github-actions>
- A working example: <https://github.com/Zinn-Digital/deploy-action-example>
- The same deploy from your terminal: `npx zinnector apps deploy . --app my-app`
- Support: <https://zinndigital.com/contact>

This repository is generated from the Zinn Digital monorepo. Please open issues here; changes
are made upstream and synced.

Made by Zinn Digital® Ltd. MIT licensed.
