# Proof Gate CLI and GitHub Action

[Start with the copyable prompt](../README.md) if you just want to check an answer.

A tiny CLI and GitHub Action that makes `done` require class-aware, inspectable evidence.

Most workflows use one word for several different claims:

- code changed
- checks passed
- a PR merged
- a deploy marker moved
- a live system behaved correctly
- a team correctly decided not to ship

`proof-gate` forces the claim to name its proof class and then runs the matching verifier. It does not pretend that a pointer is truth. Every pass prints an honesty depth. With several pieces of evidence, it's the depth of the least checked one:

```text
existence < shape < inspected < reran
```

## Install

```bash
npx @relaxedg/proof-gate@latest --help
```

For a local checkout:

```bash
npm install
npm run build
npm test
npm run check
```

## Quick demo

The examples are in the repo, so clone it first:

```bash
git clone https://github.com/gregbond/proof-gate
cd proof-gate
npx @relaxedg/proof-gate@latest check examples/toy-service/tasks
```

Example output:

```text
PASS LOCAL-1 [local/existence]: file exists: ../evidence/unit-test.txt
PASS PR-1 [ci/shape]: looks like a GitHub link, not looked up without --github: https://github.com/gregbond/proof-gate/pull/6
PASS DEPLOY-1 [deploy/inspected]: release marker sha matches abc123
PASS RUNTIME-1 [runtime/inspected]: runtime receipt status 200
PASS NO-GO-1 [no-go/inspected]: no-go evidence file inspected: ../evidence/no-go.md
SKIP TODO-1: status is in_progress
```

`PR-1` passed on the look of its link. Add `--github` and the gate asks GitHub about it.

And three lies this exists to reject:

```text
FAIL LIE-1: status=done requires a proof_state from local_only, pr_open, merged, deployed, runtime_proven, closed_no_go; got missing
FAIL LIE-2: proof_state=runtime_proven cannot be justified by class=local; expected one of runtime, db, visual
FAIL LIE-3: merged requires --github, so GitHub can be asked whether it merged
```

## Proof classes

Opinionated defaults:

- `local`: local files or commands
- `ci`: CI, PR, check, or commit evidence
- `deploy`: release marker inspection, usually a SHA comparison
- `runtime`: live healthcheck rerun or saved runtime receipt inspection
- `db`: query rerun or DB receipt inspection
- `visual`: screenshot/image inspection
- `no-go`: proof that the correct outcome was not to ship

`closed_no_go` is first-class. A stopped lane can be the correct result when the proof says stop.

## Task contract

```yaml
id: RUNTIME-1
status: done
proof_state: runtime_proven
proof:
  class: runtime
  evidence:
    - type: receipt
      value: ../evidence/runtime-receipt.json
      expected_status: 200
```

`status: done` requires a non-`none` `proof_state`, a coherent `proof.class`, and at least one evidence pointer that the class verifier can inspect or rerun.

A task whose status is `todo`, `open`, `pending` or `in_progress` is skipped, as long as it claims nothing yet. In a pull request, every proof block has to pass.

## PR body check

Put a fenced `Proof:` block in the PR body:

````markdown
Proof:
```yaml
id: PR-42
status: done
proof_state: deployed
expected_sha: abc123
proof:
  class: deploy
  evidence:
    - type: release_json
      value: examples/toy-service/release.json
      expected_sha: abc123
```
````

Then run:

```bash
npx @relaxedg/proof-gate@latest check-pr pr-body.md
```

If the body has several `Proof:` blocks, each one is checked. Relative paths start at the body file's folder, which is the top of the checkout in the GitHub Action. Evidence has to be a file inside the checkout, or in the body file's folder if you keep that file somewhere else.

## Did it merge?

```bash
npx @relaxedg/proof-gate@latest check examples/toy-service/github --github
```

`--github` asks GitHub about each link:

| Link | `merged` passes when | `pr_open` passes when |
| --- | --- | --- |
| Pull request | it merged into the default branch | it's open or merged |
| Commit | it's on the default branch | it exists |
| Actions run | it succeeded, next to a PR or commit that merged | it succeeded |

A `merged` claim fails without `--github`. The lookup checks the link. It can't tell whether that change is the one the task is about.

Set `GITHUB_TOKEN` for private repos.

## Is it live?

```yaml
id: DEPLOY-12
status: done
proof_state: deployed
proof:
  class: deploy
  evidence:
    - type: version
      value: https://example.com/version.json
      change: https://github.com/you/your-site/pull/12
```

With `--network`, this reads the commit your site says it's running, then asks GitHub whether that commit has the pull request in its history. It still passes after later deploys, because they have it too. Use `expected_sha` instead of `change` when you want one exact commit, or when the code isn't on GitHub.

Your site has to publish its commit first. Either of these works:

- JSON with a `sha`, `commit` or `release_sha` field. For another name, add `field: git.commit.id`
- a text file that starts with the commit

Publish the full commit. A shortened one can't confirm a full `expected_sha`.

Most hosts give your build the commit in a variable, such as `VERCEL_GIT_COMMIT_SHA`, `CF_PAGES_COMMIT_SHA`, Netlify's `COMMIT_REF`, or `GITHUB_SHA` in Actions. Write it out as the build's last step:

```bash
echo "{\"commit\":\"$GITHUB_SHA\"}" > dist/version.json
```

## GitHub Action

```yaml
name: proof-gate
on:
  pull_request:
    types: [opened, edited, synchronize, reopened]

jobs:
  proof-gate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: gregbond/proof-gate@v0.3
        with:
          mode: pr
```

For a task directory:

```yaml
- uses: actions/checkout@v5
- uses: gregbond/proof-gate@v0.3
  with:
    mode: check
    path: examples/toy-service/tasks
```

The Action always looks up GitHub links, with its own token. In a private repo, give the job `contents: read`, `pull-requests: read` and `actions: read`.

Leave `network` and `allow-exec` off unless you trust everyone who can open a pull request. They call URLs and run commands that come from the proof.

A folder with no proof files fails, and subfolders aren't searched. Point `path` at the folder that holds them.

## What v0.3 can and cannot prove

`proof-gate` does not magically prove every external truth. It makes proof claims inspectable, class-aware, and verifier-backed with explicit honesty depth.

Current verifier depths:

| Class | v0.3 behavior | Typical depth |
| --- | --- | --- |
| local | file exists, or command exits 0 with `--allow-exec` | existence or reran |
| ci | the look of a GitHub link, or a lookup with `--github` | shape or inspected |
| deploy | reads a release marker, from a file or from the live site with `--network`, and compares it with a SHA. On a live site it can look for a merged change too | inspected |
| runtime | reads saved receipt, or performs GET with `--network` | inspected or reran |
| db | reads count receipt, or runs command/query with `--allow-exec` | inspected or reran |
| visual | verifies screenshot magic bytes | inspected |
| no-go | requires reason plus non-empty file or URL | inspected or shape |

What a pass on a live site still doesn't tell you:

- **The version is the site's own word.** A marker written before the build finished, or left out of a rollback, can be wrong. One request also reads one server, and may get a cached copy.
- **It can't tell that the address is your site.** In a pull request, whoever wrote the proof chose the address.
- **In the history isn't the same as in effect.** A change that was merged and later reverted is still in the running commit's history. So is one behind a switch that's off. Pair the version with a check of what the change did.

The class to verifier seam is the product. Richer adapters should raise claims from `existence` or `shape` to `inspected` or `reran`.

## Contributing

v0.3 is intentionally small. The most useful contributions are new verifiers that raise honesty depth from `existence` or `shape` to `inspected` or `reran`, especially for real CI, deploy, runtime, DB, and issue-tracker workflows.

If you try `proof-gate` and it does not fit where your team declares "done," please open an issue with:

- where the done signal lives
- what evidence already exists
- what proof class you expected
- what verifier would make the claim inspectable or rerunnable

## Essay

Read the launch essay: [Done Means Proven](done-means-proven.md).
