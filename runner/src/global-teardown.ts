import { compose, writeLogs } from './docker.ts';

export default async function globalTeardown() {
  await Promise.allSettled(['web', 'database-migration'].map(writeLogs));

  if(process.env.KEEP_STACK) {
    console.log('KEEP_STACK is set, use `pnpm stack:down` to stop the containers.');
    return;
  }

  await compose('--profile', 'adapters', 'down', '--volumes', '--remove-orphans', '--timeout', '1');
}
