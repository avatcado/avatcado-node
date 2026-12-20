// Release jobs consume an approved tarball. Never check out a PR, rebuild the
// package in the publisher, run its scripts or pass it registry credentials.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const repository = "avatcado/avatcado-node";
const repoId = 1184445076;
const ownerId = 295582348;
const packageName = "@avatcado/node";
const registry = "https://registry.npmjs.org";
const sha = /^[a-f0-9]{40}$/;
const versionPattern =
  /^(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})$/;
const hash = (data) => createHash("sha256").update(data).digest("hex");
const fileFor = ({ version }) => "avatcado-node-" + version + ".tgz";
const maxSize = 25 * 1024 * 1024;

function id(value) {
  assert.match(value, /^[1-9]\d{0,15}$/);
  assert.ok(Number.isSafeInteger(Number(value)));
  return Number(value);
}
export function parseRelease(env) {
  assert.equal(env.RELEASE_ENABLED, "true");
  assert.equal(env.GITHUB_REPOSITORY, repository);
  assert.equal(id(env.GITHUB_REPOSITORY_ID), repoId);
  assert.equal(id(env.GITHUB_REPOSITORY_OWNER_ID), ownerId);
  assert.equal(env.GITHUB_REF, "refs/heads/main");
  assert.equal(
    env.GITHUB_WORKFLOW_REF,
    repository + "/.github/workflows/publish.yml@refs/heads/main",
  );
  assert.equal(env.GITHUB_EVENT_NAME, "workflow_dispatch");
  assert.equal(env.GITHUB_RUN_ATTEMPT, "1");
  assert.equal(id(env.GITHUB_ACTOR_ID), id(env.RELEASE_ACTOR_ID));
  id(env.RELEASE_APPROVER_ID);
  const input = JSON.parse(env.RELEASE_INPUTS);
  assert.deepEqual(Object.keys(input).sort(), [
    "artifact",
    "commit",
    "digest",
    "pr",
    "run",
    "version",
  ]);
  for (const name of ["run", "artifact", "pr"]) id(input[name]);
  assert.match(input.commit, sha);
  assert.equal(input.commit, env.GITHUB_SHA);
  assert.match(input.digest, /^[0-9a-f]{64}$/);
  assert.match(input.version, versionPattern);
  return input;
}

export function grant(input) {
  return hash(
    [
      "v1",
      "npm",
      repoId,
      input.commit,
      input.pr,
      input.run,
      input.artifact,
      input.digest,
      input.version,
    ].join("\n"),
  );
}

function checkRepo(repo) {
  assert.equal(repo.id, repoId);
  assert.equal(repo.owner.id, ownerId);
  assert.equal(repo.full_name, repository);
}

export async function authorize(env, read, now) {
  const input = parseRelease(env);
  const { commit, pr, run, artifact, digest } = input;
  const [main, pull, build, record, statuses] = await Promise.all([
    read("commits/main"),
    read("pulls/" + pr),
    read("actions/runs/" + run),
    read("actions/artifacts/" + artifact),
    read("commits/" + commit + "/statuses?per_page=100"),
  ]);
  assert.equal(main.sha, commit);
  assert.match(main.commit.tree.sha, sha);
  checkRepo(pull.base.repo);
  assert.equal(pull.base.ref, "main");
  assert.equal(pull.number, id(pr));
  assert.equal(pull.merged, true);
  assert.equal(pull.merge_commit_sha, commit);
  assert.match(pull.head.sha, sha);
  checkRepo(build.repository);
  assert.equal(build.path, ".github/workflows/ci.yml");
  assert.equal(build.event, "pull_request");
  assert.equal(build.id, id(run));
  assert.equal(build.head_sha, pull.head.sha);
  assert.equal(build.run_attempt, 1);
  assert.equal(build.status, "completed");
  assert.equal(build.conclusion, "success");
  assert.equal(record.id, id(artifact));
  assert.equal(record.expired, false);
  assert.ok(
    Number.isSafeInteger(record.size_in_bytes) &&
      record.size_in_bytes > 0 &&
      record.size_in_bytes <= maxSize,
  );
  assert.match(record.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(record.workflow_run.id, build.id);
  assert.equal(record.workflow_run.head_sha, pull.head.sha);
  assert.equal(record.workflow_run.repository_id, repoId);
  const filename = fileFor(input);
  const tested = record.name.slice(10, 50);
  assert.match(tested, sha);
  assert.equal(
    record.name,
    "candidate-" + tested + "-" + digest + "-" + filename,
  );
  const merge = await read("git/commits/" + tested);
  assert.equal(merge.sha, tested);
  assert.equal(merge.tree.sha, main.commit.tree.sha);
  assert.equal(merge.parents.length, 2);
  assert.equal(merge.parents[1].sha, pull.head.sha);
  assert.equal(merge.parents[0].sha, main.parents[0].sha);
  // Only the latest status in this context counts, including revocations.
  const approval = statuses.find(
    (s) => s.context.toLowerCase() === "avatcado release / npm",
  );
  assert.equal(approval.creator.id, id(env.RELEASE_APPROVER_ID));
  assert.equal(approval.state, "success");
  assert.equal(approval.description, "npm " + grant(input));
  const age = (now ?? Date.now()) - Date.parse(approval.created_at);
  assert.ok(age >= 0 && age < 3600000);
  return { ...input, filename };
}

function verifyBytes(input, data) {
  assert.ok(data.length > 0 && data.length <= maxSize);
  assert.equal(hash(data), input.digest);
}

export function checkPackage(input, data, pkg) {
  verifyBytes(input, data);
  assert.equal(pkg.name, packageName);
  assert.equal(pkg.version, input.version);
  assert.ok(!pkg.private);
  assert.equal(pkg.repository.type, "git");
  assert.equal(pkg.repository.url, "https://github.com/" + repository + ".git");
  assert.deepEqual(pkg.publishConfig, { access: "public" });
}

class TransientRead extends Error {
  constructor(response) {
    super("Registry propagation has not completed");
    const value = response.headers.get("retry-after");
    if (value === null) this.wait = 0;
    else if (/^\d+$/.test(value)) this.wait = Number(value) * 1000;
    else {
      const date = Date.parse(value);
      assert.equal(new Date(date).toUTCString(), value);
      this.wait = Math.max(0, date - Date.now());
    }
  }
}

async function download(url, request, limit, reconciliation) {
  const timeout = AbortSignal.timeout(20000);
  const res = await request(url, {
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: reconciliation
      ? AbortSignal.any([timeout, reconciliation])
      : timeout,
  });
  assert.ok(!res.redirected && (!res.url || res.url === url));
  if (res.status !== 200) {
    await res.body?.cancel();
    if (
      (reconciliation && res.status === 404) ||
      res.status === 429 ||
      res.status >= 500
    )
      throw new TransientRead(res);
    throw Error("Unexpected registry response");
  }
  let length = 0;
  const chunks = [];
  for await (const chunk of res.body) {
    length += chunk.length;
    assert.ok(length <= limit);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function releaseState(input, request = fetch, reconciliation) {
  const all = JSON.parse(
    (
      await download(
        registry + "/@avatcado%2fnode",
        request,
        8 * 1024 * 1024,
        reconciliation,
      )
    ).toString("utf8"),
  );
  assert.equal(all.name, packageName);
  const latest = all["dist-tags"].latest;
  assert.match(latest, versionPattern);
  const item = all.versions[input.version];
  if (!item) {
    const proposal = input.version.split(".").map(Number);
    const current = latest.split(".").map(Number);
    const first = current.findIndex((value, i) => value !== proposal[i]);
    assert.ok(first >= 0 && proposal[first] > current[first]);
    return "absent";
  }
  assert.equal(item.name, packageName);
  assert.equal(item.version, input.version);
  assert.equal(
    item.dist.tarball,
    registry + "/" + packageName + "/-/node-" + input.version + ".tgz",
  );
  verifyBytes(
    input,
    await download(item.dist.tarball, request, maxSize, reconciliation),
  );
  assert.equal(latest, input.version);
  return "present";
}

// A registry timeout may follow a successful write. Reconcile by reading only.
export async function publish(
  read,
  send,
  delay,
  beforeWrite,
  now = () => performance.now(),
) {
  const initial = await read();
  if (initial === "present") return "already published";
  assert.equal(initial, "absent");
  await beforeWrite();
  let uncertain = false;
  try {
    await send();
  } catch {
    uncertain = true;
  }
  // Registry metadata may appear several minutes before the CDN serves the
  // exact tarball. Only safe public GETs run inside this bounded read phase.
  const budget = 480000;
  const end = now() + budget;
  const deadline = AbortSignal.timeout(budget);
  let wait = 10000;
  for (let i = 0; i < 48 && now() + wait < end; i++) {
    await delay(wait);
    if (now() >= end || deadline.aborted) break;
    wait = 10000;
    try {
      const state = await read(deadline);
      if (state === "present") return uncertain ? "recovered" : "published";
      assert.equal(state, "absent");
    } catch (error) {
      if (error instanceof TransientRead) wait = Math.max(wait, error.wait);
      else if (error.name !== "TimeoutError") throw error;
    }
  }
  throw Error("No matching publication found");
}

async function main(env, action) {
  const input = parseRelease(env);
  const authorizeNow = () => {
    assert.ok(env.GH_TOKEN);
    return authorize(env, async (path) => {
      const response = await fetch(
        "https://api.github.com/repos/" + repository + "/" + path,
        {
          headers: {
            authorization: "Bearer " + env.GH_TOKEN,
            accept: "application/vnd.github+json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(20000),
        },
      );
      assert.equal(response.status, 200);
      return response.json();
    });
  };
  if (action === "authorize") return authorizeNow();
  const cwd = join(env.RUNNER_TEMP, "npm-release");
  const file = fileFor(input);
  assert.deepEqual(readdirSync(cwd), [file]);
  const path = join(cwd, file);
  const info = lstatSync(path);
  assert.ok(
    info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= maxSize,
  );
  const data = readFileSync(path);
  verifyBytes(input, data);
  if (action === "inspect") {
    const raw = execFileSync("tar", ["-xOzf", path, "package/package.json"], {
      cwd,
      timeout: 15000,
      maxBuffer: 65536,
    });
    checkPackage(input, data, JSON.parse(raw.toString("utf8")));
    return;
  }
  assert.equal(action, "publish");
  assert.equal(env.GITHUB_JOB, "publish");
  assert.ok(
    env.ACTIONS_ID_TOKEN_REQUEST_URL && env.ACTIONS_ID_TOKEN_REQUEST_TOKEN,
  );
  assert.ok(!env.NPM_TOKEN && !env.NODE_AUTH_TOKEN && !env.GITHUB_TOKEN);
  // npm only receives its short-lived identity and runner context.
  const cliEnv = { ...env };
  delete cliEnv.GH_TOKEN;
  const [major, minor, patch] = execFileSync("npm", ["--version"], {
    cwd,
    env: cliEnv,
    encoding: "utf8",
  })
    .trim()
    .split(".")
    .map(Number);
  assert.ok(
    major > 11 || (major === 11 && (minor > 5 || (minor === 5 && patch >= 1))),
  );
  const result = await publish(
    (signal) => releaseState(input, fetch, signal),
    () => {
      execFileSync(
        "npm",
        [
          "publish",
          path,
          "--ignore-scripts",
          "--access=public",
          "--provenance",
          "--registry=" + registry,
          "--fetch-retries=0",
          "--userconfig=/dev/null",
        ],
        { cwd, env: cliEnv, timeout: 120000, stdio: "ignore" },
      );
    },
    sleep,
    authorizeNow,
  );
  console.log(packageName, input.version, result);
}

if (import.meta.main) {
  main(process.env, process.argv[2]).catch(() => {
    console.error(
      "Could not verify the release authorization or the registry result. Check the exact package before retrying.",
    );
    process.exitCode = 1;
  });
}
