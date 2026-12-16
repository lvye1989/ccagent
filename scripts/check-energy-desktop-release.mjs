import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { releasePolicy } from './release-policy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const releaseRef = 'refs/heads/power_rule';
const exactSha = /^[a-f0-9]{40}$/;
const exactVersion = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;

function gitAtRoot(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000 }).trim();
}

function cleanCheckoutHead(git) {
  if (git(['status', '--porcelain', '--untracked-files=normal'])) throw new Error('Energy desktop delivery requires a clean checkout.');
  const head = git(['rev-parse', '--verify', 'HEAD']);
  if (!exactSha.test(head)) throw new Error('A full release commit is required.');
  return head;
}

function requireCurrentPowerRule(head, git) {
  const [remoteHead, remoteRef] = git(['ls-remote', '--exit-code', '--heads', 'origin', releaseRef]).split(/\s+/);
  if (remoteRef !== releaseRef || remoteHead !== head) {
    throw new Error('The checkout must match the current origin/power_rule commit.');
  }
}

export function checkEnergyDesktopReleaseSource(git = gitAtRoot) {
  if (git(['symbolic-ref', 'HEAD']) !== releaseRef) throw new Error('Energy desktop delivery requires the power_rule branch.');
  const head = cleanCheckoutHead(git);
  requireCurrentPowerRule(head, git);
  return head;
}

export function checkGitHubDesktopReleaseSource(env, version, git = gitAtRoot) {
  const energy = env.GITHUB_EVENT_NAME === 'push';
  if (!energy && env.GITHUB_EVENT_NAME !== 'workflow_dispatch') throw new Error('Unsupported release event.');
  if (!exactVersion.test(version)) throw new Error('A stable package version is required.');
  const tagRef = 'refs/tags/' + (energy ? 'energy-windows-v' : 'v') + version;
  if (energy ? env.GITHUB_REF !== tagRef : 'refs/tags/' + env.REQUESTED_TAG !== tagRef) {
    throw new Error('The release tag must match the exact package version and release channel.');
  }
  const head = cleanCheckoutHead(git);
  if (env.CHECKED_RELEASE_COMMIT && env.CHECKED_RELEASE_COMMIT !== head) {
    throw new Error('The signing checkout must match the verified commit.');
  }
  const peeledRef = tagRef + '^{}';
  const remoteTags = new Map(git(['ls-remote', '--exit-code', '--tags', 'origin', tagRef, peeledRef])
    .split(/\r?\n/).map(line => {
      const [object, ref] = line.split(/\s+/);
      return [ref, object];
    }));
  const tagObject = remoteTags.get(tagRef);
  if (!exactSha.test(tagObject) || (remoteTags.get(peeledRef) ?? tagObject) !== head) {
    throw new Error('The remote release tag must resolve to the exact checkout commit.');
  }
  // For an annotated tag GitHub may supply the tag object ID as well as the commit ID.
  if (energy && env.GITHUB_SHA !== head && env.GITHUB_SHA !== tagObject) {
    throw new Error('The release checkout must match the triggering tag push.');
  }
  if (energy) requireCurrentPowerRule(head, git);
  return head;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === '--github') {
    const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(checkGitHubDesktopReleaseSource(process.env, version));
  } else {
    await releasePolicy([], process.env);
    console.log('Windows energy release source ' + checkEnergyDesktopReleaseSource());
  }
}
