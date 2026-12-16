import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { releasePolicy } from './release-policy.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const releaseRef = 'refs/heads/power_rule';
const exactSha = /^[a-f0-9]{40}$/;

function gitAtRoot(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', timeout: 30_000 }).trim();
}

export function checkEnergyDesktopReleaseSource(git = gitAtRoot) {
  if (git(['symbolic-ref', 'HEAD']) !== releaseRef) throw new Error('Energy desktop delivery requires the power_rule branch.');
  if (git(['status', '--porcelain', '--untracked-files=normal'])) throw new Error('Energy desktop delivery requires a clean checkout.');
  const head = git(['rev-parse', '--verify', 'HEAD']);
  const [remoteHead, remoteRef] = git(['ls-remote', '--exit-code', '--heads', 'origin', releaseRef]).split(/\s+/);
  if (!exactSha.test(head) || remoteRef !== releaseRef || remoteHead !== head) {
    throw new Error('The checkout must match the current origin/power_rule commit.');
  }
  return head;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await releasePolicy([], process.env);
  console.log('Windows energy release source ' + checkEnergyDesktopReleaseSource());
}
