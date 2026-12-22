import { randomBytes, randomUUID, scryptSync } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { getInstances, gw2meUrl } from './adapters.ts';
import { envDir } from './docker.ts';

/** Reference implementation: `packages/demo-setup/setup.ts` in gw2.me */
function createClientSecret() {
  const secret = randomBytes(32);
  const salt = randomBytes(16);
  const hash = scryptSync(secret, salt, 32);

  return {
    clientSecret: secret.toString('base64url'),
    clientSecretHashed: `${salt.toString('base64')}:${hash.toString('base64')}`,
  };
}

/** Creates one application with one client per adapter instance and writes the credentials to `.generated/env/<instance>.env` */
export async function seed(connectionString: string) {
  const db = new pg.Client({ connectionString });
  await db.connect();

  rmSync(envDir, { recursive: true, force: true });
  mkdirSync(envDir, { recursive: true });

  try {
    const ownerId = randomUUID();
    await db.query('INSERT INTO "User" ("id", "name", "updatedAt") VALUES ($1, $2, now())', [ownerId, 'integration-owner']);

    for(const instance of getInstances()) {
      const applicationId = randomUUID();
      const clientId = randomUUID();
      const isPublic = instance.authMethod === 'none';

      await db.query(
        'INSERT INTO "Application" ("id", "name", "ownerId", "updatedAt") VALUES ($1, $2, $3, now())',
        [applicationId, instance.id, ownerId]
      );
      await db.query(
        'INSERT INTO "Client" ("id", "type", "callbackUrls", "applicationId", "updatedAt") VALUES ($1, $2, $3, $4, now())',
        [clientId, isPublic ? 'Public' : 'Confidential', [instance.redirectUri], applicationId]
      );

      const env: Record<string, string> = {
        GW2ME_URL: gw2meUrl,
        CLIENT_ID: clientId,
        AUTH_METHOD: instance.authMethod,
        REDIRECT_URI: instance.redirectUri,
        PORT: instance.port.toString(),
      };

      if(!isPublic) {
        const { clientSecret, clientSecretHashed } = createClientSecret();
        await db.query(
          'INSERT INTO "ClientSecret" ("id", "secret", "clientId", "updatedAt") VALUES ($1, $2, $3, now())',
          [randomUUID(), clientSecretHashed, clientId]
        );

        env.CLIENT_SECRET = instance.variant === 'wrong-secret'
          ? createClientSecret().clientSecret
          : clientSecret;
      }

      if(instance.variant === 'par') { env.USE_PAR = 'true'; }
      if(instance.variant === 'dpop') { env.USE_DPOP = 'true'; }

      writeFileSync(
        join(envDir, `${instance.id}.env`),
        Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join('')
      );
    }
  } finally {
    await db.end();
  }
}
