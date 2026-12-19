# Publishing @avatcado/node

A pull request runs the publisher policy tests without registry access. Changing the SDK, pushing a tag or creating a GitHub release does not grant publishing access.

The release service dispatches [publish.yml](../workflows/publish.yml) on protected main after the candidate passes CI, independent installation and staging checks. It must identify the exact merged pull request, tested artifact ID, version, SHA-256, current main commit and CI run. The job compares the merge tree with the tested tree and checks the previous main commit. It also checks the latest release status and the identity that granted it. A grant expires after an hour.

The inspection job checks the tarball and its package metadata without npm publishing rights. The publisher downloads that same immutable artifact. It verifies the digest again, rechecks authorization after registry lookup and uses [npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) from the main-only `npm` environment. No npm token is needed. It never runs the SDK, package lifecycle hooks or code from a contributor's branch.

## Operations

Keep `RELEASE_ENABLED` unset until CI uploads candidates, main is protected, and both automation identities and registry trust are configured. The numeric GitHub actor and status creator IDs are pinned in `RELEASE_ACTOR_ID` and `RELEASE_APPROVER_ID`. Access to modify these settings or the workflow is release authority.

For a local policy check with Node 24, run `node --test .github/release/policy-checks.mjs`. No credentials or external services are required.

To pause new publications, disable the release service and set `RELEASE_ENABLED` to false. Revoke active grants and cancel queued or running jobs. Check npm before retrying an interrupted operation. The workflow sends at most one publish request, then reconciles the registry record and bytes. If the version and download already match, a fresh dispatch completes without another write. A mismatch blocks the release. Never reuse an occupied version. The release service must still verify a clean registry install before promotion.
