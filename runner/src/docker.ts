import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { type Adapter, browserPort, getInstances, gw2mePort, rootDir } from './adapters.ts';

const exec = promisify(execFile);

export const generatedDir = join(rootDir, '.generated');
export const envDir = join(generatedDir, 'env');
export const logDir = join(rootDir, 'runner/test-results/logs');
const generatedComposeFile = join(generatedDir, 'compose.json');

async function docker(...args: string[]): Promise<string> {
  try {
    const { stdout, stderr } = await exec('docker', args, { cwd: rootDir, maxBuffer: 256 * 1024 * 1024 });
    // `docker compose logs` writes the stderr of the containers to stderr
    return args.includes('logs') ? stdout + stderr : stdout;
  } catch(error) {
    const { stdout, stderr } = error as { stdout?: string, stderr?: string };
    throw new Error(`docker ${args.join(' ')} failed\n${stdout ?? ''}${stderr ?? ''}`, { cause: error });
  }
}

export function compose(...args: string[]) {
  return docker('compose', '-f', join(rootDir, 'stack/compose.yml'), '-f', generatedComposeFile, ...args);
}

/**
 * The browser runs in the official Playwright image, so the host doesn't need any browser or system libraries.
 * It shares the network namespace of gw2.me like the adapters. The image only contains the browsers,
 * so the server is mounted from the installed npm package, which also makes sure the versions always match.
 */
function getBrowserService() {
  const require = createRequire(createRequire(import.meta.url).resolve('@playwright/test/package.json'));
  const playwrightCore = dirname(createRequire(require.resolve('playwright/package.json')).resolve('playwright-core/package.json'));
  const { version } = JSON.parse(readFileSync(join(playwrightCore, 'package.json'), 'utf-8'));

  return {
    image: `mcr.microsoft.com/playwright:v${version}-noble`,
    command: ['node', '/playwright-core/cli.js', 'run-server', '--host', '0.0.0.0', '--port', browserPort.toString()],
    volumes: [`${realpathSync(playwrightCore)}:/playwright-core:ro`],
    network_mode: 'service:web',
    init: true,
    user: 'pwuser',
    mem_limit: '2g',
  };
}

/** Generates the compose file with the browser and one service for every adapter instance */
export function writeComposeFile() {
  const instances = getInstances();

  // the runner only connects to the browser (using a random host port), everything else is accessed through the browser.
  // For debugging gw2.me and the adapters are also available on the host.
  const debugPorts = process.env.KEEP_STACK
    ? [gw2mePort, ...instances.map(({ port }) => port)].map((port) => `127.0.0.1:${port}:${port}`)
    : [];

  mkdirSync(envDir, { recursive: true });
  writeFileSync(generatedComposeFile, JSON.stringify({
    services: {
      web: {
        ports: [`127.0.0.1::${browserPort}`, ...debugPorts]
      },
      browser: getBrowserService(),
      ...Object.fromEntries(instances.map((instance) => [instance.id, {
        image: instance.adapter.image,
        pull_policy: 'never',
        network_mode: 'service:web',
        mem_limit: '512m',
        // created by the seed step
        env_file: [{ path: join(envDir, `${instance.id}.env`), required: false }],
        // instances are started by the tests when they are needed
        profiles: ['adapters'],
      }]))
    }
  }, undefined, 2));
}

export function buildAdapter({ image, dir }: Adapter) {
  return docker('build', '--tag', image, dir);
}

/** Removes the image of a previous build, so the tests can't accidentally use an outdated adapter */
export function removeImage({ image }: Adapter) {
  return docker('image', 'rm', '--force', image);
}

export async function writeLogs(service: string) {
  mkdirSync(logDir, { recursive: true });
  const file = join(logDir, `${service}.log`);
  writeFileSync(file, await compose('logs', '--no-color', '--no-log-prefix', '--timestamps', service));
  return file;
}
