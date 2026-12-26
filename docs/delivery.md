# Lotus Next delivery

Use [Feature acceptance](../.github/workflows/ci.yml) on the current PR merge
into dev. For a failed lane, rerun its job in the same run and retain the first
failure. [Local verification commands](verification.md)

## Merge order

Development and review run in parallel. `dev` accepts one pull request at a time,
in merge order: it requires `Feature acceptance`, `Browser acceptance`, `Node 22`,
`Node 24`, `Native Actor acceptance` (reported as `Native Actor acceptance / Native
Actor / Node 24`) and an up-to-date branch, so each merge moves the base and puts
every other open pull request behind it.

The gate is not only the aggregate: a lane that fails early holds the pull request
before the browser round finishes, so a broken unit test costs minutes rather than
the length of the browser suite.

Update a pull request's base only when it is the next one to merge: merge `dev`
into its branch, push, then wait for `Feature acceptance` on that head. GitHub's
Update branch button is disabled in this repository. A pull request behind an
unrelated merge stays behind; refreshing it straight away cancels the run already
in progress and starts over. Resolve every review conversation first — `dev`
requires conversation resolution, so even a review note that would not otherwise
block holds the merge until its thread is resolved.

## Review workflow changes

Feature Source checks the PR merge snapshot before writing its receipt. The
publisher checks the protected `dev` controller again before claiming a tag.
Both compare the entire ordered workflows with the [reviewed digests](../.github/release-workflows.json).
The protected review covers the verifier, its policy and the code run by each
approved step. A product selected for publication cannot supply that policy.

When changing either workflow, review all steps and their order, including
changes to action pins. Run `shasum -a 256 .github/workflows/{publish-npm,ci}.yml`
on the exact files and update `publisher` or `feature.current` in the same PR.
Keep the prior CI digest under `feature.previous` with its source commit prefix
if that product remains eligible. Only the current pair can control publication.
The frozen `historical` entries bind each accepted source SHA to the SHA-256 of
the JSON array of its tree ID and original CI, publisher, runtime and acceptance
test text, including final newlines. Preserve those entries across upgrades.

## Publish an approved release

Freeze `release/<accepted-Dev-SHA>` and dispatch the [npm publisher](../.github/workflows/publish-npm.yml)
from protected `dev`. Its inputs identify the accepted feature PR, source SHA,
approved version and formal tag. The workflow claims the tag and retains the
package and publication receipts.

The build checkout includes full Git history. Before sealing the dist inventory,
the build writes `dist/release-notes-v1.json` with the package identity, source
revision and up to 64 recent non-merge subjects since the previous reachable
numeric Lotus tag. Bodhi can display those changes directly from the npm package.

Before enabling publication, a repository administrator verifies the active
tag ruleset for `refs/tags/lotus-next-v*` and sets `LOTUS_RELEASE_TAG_RULESET_ID`.
Check that the include is exact, excludes are empty, updates and deletions are
restricted, and there are zero bypass actors. The runtime records whether it
can see bypass actors. Select a version with known provenance.

## Retry and promote

The publisher retries `ETARGET` for the requested version and download `E404`
for its exact tarball within the same 10-minute readback window.
Retry the failed publication job in its original run. If the retained package
or history has expired, use a reviewed recovery for that exact release.
[Publication retry coverage](../scripts/publish-workflow-policy.test.mjs)

Open the frozen source's promotion PR to main once the formal package has been
published. Use [Main Admission](../.github/workflows/main-promotion.yml) for the
source and registry proof. The [paired npm tag workflow](../.github/workflows/promote-paired-npm-tag.yml)
handles its explicitly named release.

[Historical delivery guides and audit](https://github.com/bigduu/lotus-next/tree/4fb6c83536edcff7fe3c62e5e8ff9dcc12ee6b58/docs)
