import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const rootDir = resolve(import.meta.dirname, '../..');
export const adaptersDir = join(rootDir, 'adapters');

// These ports are only used inside of the shared network namespace, so they can't conflict with anything on the host.
// They are only published if KEEP_STACK is set.

/** Has to match `stack/compose.yml` */
export const gw2mePort = 4100;
export const gw2meUrl = `http://localhost:${gw2mePort}`;

/** Port of the Playwright server the browser runs in */
export const browserPort = 4101;

/** Adapter ports are assigned from here on, one per instance */
const FIRST_ADAPTER_PORT = 4102;

export const authMethods = ['client_secret_basic', 'client_secret_post', 'none'] as const;
export type AuthMethod = typeof authMethods[number];

const features = ['pkce', 'discovery', 'refresh', 'revoke', 'introspect', 'par', 'dpop', 'iss_check'] as const;
type Feature = typeof features[number];

/** Content of `capabilities.json` */
export type Capabilities = {
  library: string,
  language: string,
  auth_methods: AuthMethod[],
  /** Path of the redirect URI, for libraries that don't support a custom path. The default is `/callback` */
  callback_path?: string,
} & Record<Feature, boolean>;

export interface Adapter {
  /** Name of the directory in `adapters/` */
  name: string,
  dir: string,
  image: string,
  capabilities: Capabilities,
}

/**
 * - `default`: plain authorization code flow
 * - `par`: started with `USE_PAR=true`
 * - `dpop`: started with `USE_DPOP=true`
 * - `wrong-secret`: started with a client secret that is not valid for the client
 */
export type Variant = 'default' | 'par' | 'dpop' | 'wrong-secret';

/** One running configuration of an adapter with its own application and client in gw2.me */
export interface Instance {
  id: string,
  adapter: Adapter,
  authMethod: AuthMethod,
  variant: Variant,
  port: number,
  url: string,
  redirectUri: string,
}

function readCapabilities(name: string): Capabilities {
  const file = join(adaptersDir, name, 'capabilities.json');
  const capabilities = JSON.parse(readFileSync(file, 'utf-8')) as Capabilities;

  // fail early, a typo would otherwise silently skip tests
  const fail = (message: string) => { throw new Error(`${file}: ${message}`); };
  const known = new Set<string>(['library', 'language', 'auth_methods', 'callback_path', ...features]);

  for(const key of Object.keys(capabilities)) {
    if(!known.has(key)) { fail(`unknown key "${key}"`); }
  }
  for(const key of ['library', 'language'] as const) {
    if(typeof capabilities[key] !== 'string') { fail(`"${key}" has to be a string`); }
  }
  for(const feature of features) {
    if(typeof capabilities[feature] !== 'boolean') { fail(`"${feature}" has to be a boolean`); }
  }
  if(!Array.isArray(capabilities.auth_methods) || capabilities.auth_methods.length === 0 || !capabilities.auth_methods.every((method) => authMethods.includes(method))) {
    fail(`"auth_methods" has to be a non-empty subset of ${authMethods.join(', ')}`);
  }
  if(capabilities.callback_path !== undefined && !/^\/[^?#]+$/.test(capabilities.callback_path)) {
    fail('"callback_path" has to be a path starting with "/"');
  }
  if(capabilities.auth_methods.includes('none') && !capabilities.pkce) {
    fail('gw2.me requires PKCE for public clients, so auth method "none" needs "pkce"');
  }

  return capabilities;
}

export function getAdapters(): Adapter[] {
  return readdirSync(adaptersDir)
    .filter((name) => existsSync(join(adaptersDir, name, 'capabilities.json')))
    .sort()
    .map((name) => ({
      name,
      dir: join(adaptersDir, name),
      image: `gw2me-integration/${name}:local`,
      capabilities: readCapabilities(name),
    }));
}

/** The adapters selected with `ADAPTERS=name,name`, or all adapters */
export function getSelectedAdapters(): Adapter[] {
  const adapters = getAdapters();
  const selected = process.env.ADAPTERS?.split(',').map((name) => name.trim()).filter(Boolean) ?? [];

  if(selected.length === 0) {
    return adapters;
  }

  for(const name of selected) {
    if(!adapters.some((adapter) => adapter.name === name)) {
      throw new Error(`Unknown adapter "${name}", available adapters: ${adapters.map(({ name }) => name).join(', ')}`);
    }
  }

  return adapters.filter(({ name }) => selected.includes(name));
}

/** Deterministic, because this is evaluated separately in the setup and in every Playwright worker */
export function getInstances(): Instance[] {
  let port = FIRST_ADAPTER_PORT;

  return getSelectedAdapters().flatMap((adapter) => {
    const { auth_methods, callback_path = '/callback', par, dpop } = adapter.capabilities;

    return auth_methods.flatMap((authMethod) => {
      const variants: Variant[] = [
        'default',
        ...(par ? ['par' as const] : []),
        ...(dpop ? ['dpop' as const] : []),
        ...(authMethod !== 'none' ? ['wrong-secret' as const] : []),
      ];

      return variants.map((variant): Instance => {
        const url = `http://localhost:${port}`;

        return {
          id: `${adapter.name}-${authMethod}${variant === 'default' ? '' : `-${variant}`}`,
          adapter, authMethod, variant,
          port: port++,
          url,
          redirectUri: `${url}${callback_path}`,
        };
      });
    });
  });
}
