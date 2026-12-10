# Lotus Next delivery

Use [Feature acceptance](../.github/workflows/ci.yml) on the current PR merge
into dev. For a failed lane, rerun its job in the same run and retain the first
failure. [Local verification commands](verification.md)

## Publish an approved release

Freeze `release/<accepted-Dev-SHA>` and dispatch the [npm publisher](../.github/workflows/publish-npm.yml)
from protected `dev`. Its inputs identify the accepted feature PR, source SHA,
approved version and formal tag. The workflow claims the tag and retains the
package and publication receipts.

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
