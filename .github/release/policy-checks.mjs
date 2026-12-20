import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  authorize,
  grant,
  parseRelease,
  checkPackage,
  releaseState,
  publish,
} from "./npm.mjs";

const sha = (digit) => digit.repeat(40);
const git = "avatcado/avatcado-node";
const repo = { id: 1184445076, full_name: git, owner: { id: 295582348 } };
const head = sha("a"),
  base = sha("b"),
  tested = sha("c"),
  tree = sha("d"),
  commit = sha("e");
const bytes = Buffer.from("tested package");
const digest = createHash("sha256").update(bytes).digest("hex");
const input = {
  version: "0.10.0",
  commit,
  pr: "6",
  run: "37",
  artifact: "99",
  digest,
};
const when = "2026-12-19T13:00:00Z";
const now = Date.parse(when) + 30_000;
const env = {
  GITHUB_REPOSITORY: git,
  GITHUB_REPOSITORY_ID: "1184445076",
  GITHUB_REPOSITORY_OWNER_ID: "295582348",
  GITHUB_REF: "refs/heads/main",
  GITHUB_SHA: commit,
  GITHUB_ACTOR_ID: "501",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_WORKFLOW_REF: git + "/.github/workflows/publish.yml@refs/heads/main",
  GITHUB_EVENT_NAME: "workflow_dispatch",
  RELEASE_ACTOR_ID: "501",
  RELEASE_APPROVER_ID: "509",
  RELEASE_ENABLED: "true",
  RELEASE_INPUTS: JSON.stringify(input),
};
const filename = "avatcado-node-0.10.0.tgz";
const statuses = [
  {
    context: "Avatcado release / npm",
    creator: { id: 509 },
    description: "npm " + grant(input),
    state: "success",
    created_at: when,
  },
];
function metadata() {
  return structuredClone({
    "commits/main": {
      sha: commit,
      parents: [{ sha: base }],
      commit: { tree: { sha: tree } },
    },
    "pulls/6": {
      merged: true,
      merge_commit_sha: commit,
      number: 6,
      base: { ref: "main", repo },
      head: { sha: head },
    },
    "actions/runs/37": {
      id: 37,
      run_attempt: 1,
      event: "pull_request",
      repository: repo,
      path: ".github/workflows/ci.yml",
      head_sha: head,
      status: "completed",
      conclusion: "success",
    },
    "actions/artifacts/99": {
      id: 99,
      name: "candidate-" + tested + "-" + digest + "-" + filename,
      expired: false,
      size_in_bytes: 1000,
      digest: "sha256:" + "a".repeat(64),
      workflow_run: { id: 37, head_sha: head, repository_id: repo.id },
    },
    ["git/commits/" + tested]: {
      sha: tested,
      tree: { sha: tree },
      parents: [{ sha: base }, { sha: head }],
    },
    ["commits/" + commit + "/statuses?per_page=100"]: statuses,
  });
}
test("a dispatch is inert unless explicitly enabled for a trusted main workflow and automation actor", () => {
  assert.deepEqual(parseRelease(env), input);
  for (const key of Object.keys(env)) {
    assert.throws(() => parseRelease({ ...env, [key]: "" }), key);
  }
  for (const patch of [
    { GITHUB_ACTOR_ID: "502" },
    { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_REF: "refs/tags/main" },
    { GITHUB_SHA: head },
    { GITHUB_EVENT_NAME: "pull_request_target" },
    { GITHUB_REPOSITORY_ID: "1184445077" },
  ]) {
    assert.throws(() => parseRelease({ ...env, ...patch }));
  }
  for (const patch of [
    { version: "01.1.1" },
    { version: "1.2.3-beta" },
    { version: "9.0.0;echo" },
    { version: "latest" },
    { pr: "0" },
    { artifact: "../../" },
    { digest: sha("a") },
    { commit: head },
    { run: "1e1" },
    { extra: "command" },
  ]) {
    assert.throws(() =>
      parseRelease({
        ...env,
        RELEASE_INPUTS: JSON.stringify({ ...input, ...patch }),
      }),
    );
  }
});
test("the approved tarball comes from the merged PR, matches the tested tree and needs a fresh grant", async () => {
  const check = (data, at = now) =>
    authorize(env, async (path) => data[path], at);
  const valid = await check(metadata());
  assert.equal(valid.filename, filename);
  assert.equal(valid.digest, digest);
  const key = "commits/" + commit + "/statuses?per_page=100";
  for (const change of [
    (m) => (m["commits/main"].sha = head),
    (m) => (m["commits/main"].commit.tree.sha = base),
    (m) => (m["pulls/6"].merged = false),
    (m) => (m["pulls/6"].head.sha = base),
    (m) => (m["pulls/6"].merge_commit_sha = base),
    (m) => m["pulls/6"].base.repo.id++,
    (m) => (m["actions/runs/37"].status = "queued"),
    (m) => (m["actions/runs/37"].conclusion = "skipped"),
    (m) => (m["actions/runs/37"].path = "bad.yml"),
    (m) => m["actions/runs/37"].run_attempt++,
    (m) => (m["actions/artifacts/99"].expired = true),
    (m) => m["actions/artifacts/99"].workflow_run.id++,
    (m) => (m["actions/artifacts/99"].name += ".exe"),
    (m) => (m["actions/artifacts/99"].size_in_bytes = 999999999),
    (m) => m["git/commits/" + tested].parents.pop(),
    (m) => m[key][0].creator.id++,
    (m) => (m[key][0].state = "failure"),
    (m) =>
      (m[key][0].description =
        "npm " + grant({ ...input, digest: "f".repeat(64) })),
    (m) => m[key].unshift({ ...m[key][0], state: "failure" }),
    (m) =>
      m[key].unshift({
        ...m[key][0],
        context: "AVATCADO ReLEASE / npm",
        state: "failure",
      }),
    (m) => (m[key][0].created_at = "invalid"),
  ]) {
    const altered = metadata();
    change(altered);
    await assert.rejects(check(altered), String(change));
  }
  await assert.rejects(check(metadata(), now + 3600000));
  await assert.rejects(check(metadata(), now - 3600000));
});
test("the package name, destination, repository and reviewed bytes are fixed", () => {
  const pkg = {
    name: "@avatcado/node",
    version: "0.10.0",
    repository: { type: "git", url: "https://github.com/" + git + ".git" },
    publishConfig: { access: "public" },
  };
  checkPackage(input, bytes, pkg);
  assert.throws(() => checkPackage(input, Buffer.from("different"), pkg));
  for (const patch of [
    { name: "other" },
    { version: "0.9.0" },
    { private: true },
    { repository: { url: "https://example.test/" } },
    { publishConfig: { registry: "https://example.test/", access: "public" } },
  ]) {
    assert.throws(() => checkPackage(input, bytes, { ...pkg, ...patch }));
  }
});
const tarball = "https://registry.npmjs.org/@avatcado/node/-/node-0.10.0.tgz";
const document = (latest = "0.9.0", exists = false) => ({
  name: "@avatcado/node",
  "dist-tags": { latest },
  versions: exists
    ? {
        "0.10.0": {
          name: "@avatcado/node",
          version: "0.10.0",
          dist: { tarball },
        },
      }
    : {},
});
const registry =
  (doc, blob = bytes) =>
  async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.ok(!options.headers?.authorization);
    if (url === tarball) return new Response(blob);
    assert.equal(url, "https://registry.npmjs.org/@avatcado%2fnode");
    return Response.json(doc);
  };
test("an unreadable registry, a downgrade, a moved tarball or an occupied version with different bytes stops publishing", async () => {
  assert.equal(await releaseState(input, registry(document())), "absent");
  assert.equal(
    await releaseState(input, registry(document("0.10.0", true))),
    "present",
  );
  await assert.rejects(
    releaseState(
      input,
      registry(document("0.10.0", true), Buffer.from("wrong")),
    ),
  );
  await assert.rejects(releaseState(input, registry(document("1.0.0"))));
  await assert.rejects(releaseState(input, registry(document("0.10.0"))));
  await assert.rejects(
    releaseState(input, async () => new Response(null, { status: 503 })),
  );
  const altered = document("0.10.0", true);
  altered.versions["0.10.0"].dist.tarball =
    "https://example.test/malicious.tgz";
  await assert.rejects(releaseState(input, registry(altered)));
});
test("a lost response after a successful write recovers without a duplicate or an automatic retry", async () => {
  let writes = 0,
    exists = false;
  const read = async () => (exists ? "present" : "absent");
  const send = () => {
    writes++;
    exists = true;
    throw Error("connection lost");
  };
  assert.equal(
    await publish(
      read,
      send,
      async () => {},
      async () => {},
    ),
    "recovered",
  );
  assert.equal(
    await publish(
      read,
      send,
      async () => {},
      async () => {},
    ),
    "already published",
  );
  assert.equal(writes, 1);
  await assert.rejects(
    publish(
      async () => "absent",
      async () => {
        writes++;
      },
      async () => {},
      async () => {},
    ),
  );
  assert.equal(writes, 2);
});
test("publish permission stays out of PR jobs and no lifecycle hook can run", () => {
  const yml = readFileSync(
    new URL("../workflows/publish.yml", import.meta.url),
    "utf8",
  );
  assert.match(yml, /workflow_dispatch:/);
  assert.doesNotMatch(
    yml,
    /pull_request|secrets\.|npm ci|npm install|npm run|npm_token/i,
  );
  assert.equal(yml.match(/id-token: write/g)?.length, 1);
  assert.match(yml, /environment: npm/);
  assert.match(yml, /digest-mismatch: error/);
  for (const line of yml.split("\n").filter((l) => l.includes("- uses:")))
    assert.match(line, /@[a-f0-9]{40}\b/);
});

test("the test and release jobs all have the publisher and its tested workflow in sparse checkouts", () => {
  for (const [name, count] of [
    ["publish", 2],
    ["test-publisher", 1],
  ]) {
    const yaml = readFileSync(
      new URL("../workflows/" + name + ".yml", import.meta.url),
      "utf8",
    );
    assert.equal(yaml.split("/.github/release/").length - 1, count);
    assert.equal(
      yaml.split("/.github/workflows/test-publisher.yml").length - 1,
      count,
    );
    assert.equal(
      yaml.split("/.github/workflows/publish.yml").length - 1,
      count,
    );
  }
});

test("recheck approval after registry lookup and before the only permitted write", async () => {
  const events = [];
  await assert.rejects(
    publish(
      async () => {
        events.push("read");
        return "absent";
      },
      async () => events.push("publish"),
      async () => {},
      async () => {
        events.push("approval");
        throw Error("expired");
      },
    ),
  );
  assert.deepEqual(events, ["read", "approval"]);
});
test("transient read failures after a lost response never cause a duplicate write", async () => {
  let writes = 0,
    reads = 0;
  const read = async () => {
    reads++;
    if (reads === 1) return "absent";
    if (reads === 2) throw new DOMException("timeout", "TimeoutError");
    if (reads === 3)
      return releaseState(
        input,
        async () => new Response(null, { status: 503 }),
      );
    return "present";
  };
  const result = await publish(
    read,
    () => {
      writes++;
      throw Error("lost response");
    },
    async () => {},
    async () => {},
  );
  assert.equal(result, "recovered");
  assert.equal(writes, 1);
  assert.equal(reads, 4);
});

test("only post-submit metadata and archive 404s converge, with no second upload", async () => {
  for (const failedURL of [
    tarball,
    "https://registry.npmjs.org/@avatcado%2fnode",
  ]) {
    let calls = 0,
      writes = 0,
      elapsed = 0;
    const ready = registry(document(input.version, true));
    const get = async (url, options) => {
      assert.equal(options.cache, "no-store");
      assert.equal(options.redirect, "error");
      if (url === failedURL && calls++ < 36)
        return new Response(null, { status: 404 });
      return ready(url, options);
    };
    const read = (signal) =>
      writes ? releaseState(input, get, signal) : "absent";
    const delay = async (ms) => {
      elapsed += ms;
    };
    const send = async () => {
      writes++;
      throw Error("ambiguous response");
    };
    const plan = () =>
      publish(
        read,
        send,
        delay,
        async () => {},
        () => elapsed,
      );
    await assert.rejects(
      publish(
        (signal) => releaseState(input, get, signal),
        send,
        delay,
        async () => {},
      ),
    );
    assert.equal(writes, 0);
    calls = 0;
    assert.equal(await plan(), "recovered");
    assert.equal(writes, 1);
    assert.ok(elapsed > 180000 && elapsed < 480000);
    assert.equal(await plan(), "already published");
    assert.equal(writes, 1);
  }
});

test("post-submit reads honor Retry-After or stop and never repeat an upload", async () => {
  for (const [retry, expected] of [
    ["91", 3],
    ["900", 2],
    ["garbage", 2],
  ]) {
    let elapsed = 0,
      writes = 0,
      reads = 0;
    const read = (signal) => {
      reads++;
      if (reads === 1) return "absent";
      if (reads === 2)
        return releaseState(
          input,
          async () =>
            new Response(null, {
              status: 429,
              headers: { "retry-after": retry },
            }),
          signal,
        );
      return "present";
    };
    const result = publish(
      read,
      () => {
        writes++;
      },
      async (ms) => {
        elapsed += ms;
      },
      async () => {},
      () => elapsed,
    );
    if (expected === 3) {
      assert.equal(await result, "published");
      assert.ok(elapsed >= 91000);
    } else await assert.rejects(result);
    assert.equal(writes, 1);
    assert.equal(reads, expected);
  }
});

test("post-submit conflict stops immediately and all-missing reads have a hard deadline", async () => {
  for (const conflict of [true, false]) {
    let elapsed = 0,
      reads = 0,
      writes = 0;
    const read = (signal) => {
      reads++;
      if (reads === 1) return "absent";
      if (conflict)
        return releaseState(
          input,
          registry(document(input.version, true), Buffer.from("other")),
          signal,
        );
      return releaseState(
        input,
        async () => new Response(null, { status: 404 }),
        signal,
      );
    };
    await assert.rejects(
      publish(
        read,
        () => {
          writes++;
        },
        async (ms) => {
          elapsed += ms;
        },
        async () => {},
        () => elapsed,
      ),
    );
    assert.equal(writes, 1);
    assert.ok(elapsed <= 480000);
    if (conflict) assert.equal(reads, 2);
    else assert.ok(elapsed >= 460000 && reads <= 65);
  }
});
