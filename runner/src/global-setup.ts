import { rmSync } from 'node:fs';
import { browserPort, getSelectedAdapters } from './adapters.ts';
import { buildAdapter, compose, logDir, removeImage, writeComposeFile, writeLogs } from './docker.ts';
import { seed } from './seed.ts';

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  const start = Date.now();
  const result = await run();
  console.log(`  ${name} (${((Date.now() - start) / 1000).toFixed(1)}s)`);
  return result;
}

async function startStack() {
  // remove leftovers of previous runs, including adapters that don't exist anymore
  await compose('--profile', 'adapters', 'down', '--volumes', '--remove-orphans', '--timeout', '1');

  try {
    await compose('up', '--detach', '--wait', 'web', 'browser');
  } catch(error) {
    await Promise.allSettled(['web', 'browser', 'database-migration', 'database'].map(writeLogs));
    throw error;
  }

  // environment variables set in the global setup are passed to the workers, see playwright.config.ts
  process.env.BROWSER_WS_ENDPOINT = `ws://${(await compose('port', 'web', browserPort.toString())).trim()}/`;

  const address = (await compose('port', 'database', '5432')).trim();
  await seed(`postgresql://gw2me:gw2me@${address}/gw2me`);
}

export default async function globalSetup() {
  console.log(`Setup (gw2.me image version: ${process.env.IMAGE_VERSION || 'latest'})`);

  rmSync(logDir, { recursive: true, force: true });
  writeComposeFile();

  await step('started and seeded gw2.me', startStack);

  // Build one adapter at a time, parallel builds of multiple toolchains can use up all the memory of a developer machine.
  for(const adapter of getSelectedAdapters()) {
    try {
      await step(`built ${adapter.name}`, () => buildAdapter(adapter));
    } catch(error) {
      // An adapter that doesn't build must not hide the results of the others, so this only fails the tests of that adapter.
      console.error(`  building ${adapter.name} FAILED\n${(error as Error).message}`);
      await removeImage(adapter);
    }
  }
}
