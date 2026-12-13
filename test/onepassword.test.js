import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearOpSecretCache,
  setOpSecretResolver,
} from '../build/onepassword.js';
import {
  loadSpotifyConfig,
  saveSpotifyConfig,
  spotifyFetch,
} from '../build/utils.js';
import { mockConfig, mockHttp } from './helpers.js';

const CLIENT_ID_REF = 'op://Private/Spotify AI MCP/Client ID';
const CLIENT_SECRET_REF = 'op://Private/Spotify AI MCP/credential';

test('resolves op:// secret references in a single batch call and caches them', (t) => {
  clearOpSecretCache();
  t.after(() => {
    clearOpSecretCache();
    setOpSecretResolver(undefined);
  });

  mockConfig(t, {
    clientId: CLIENT_ID_REF,
    clientSecret: CLIENT_SECRET_REF,
    onePasswordAccount: 'my.1password.com',
  });

  const calls = [];
  setOpSecretResolver((refs, account) => {
    calls.push({ refs, account });
    return new Map([
      [CLIENT_ID_REF, 'resolved-client-id'],
      [CLIENT_SECRET_REF, 'resolved-client-secret'],
    ]);
  });

  const first = loadSpotifyConfig();
  assert.equal(first.clientId, 'resolved-client-id');
  assert.equal(first.clientSecret, 'resolved-client-secret');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    refs: [CLIENT_ID_REF, CLIENT_SECRET_REF],
    account: 'my.1password.com',
  });

  const second = loadSpotifyConfig();
  assert.equal(second.clientId, 'resolved-client-id');
  assert.equal(second.clientSecret, 'resolved-client-secret');
  assert.equal(calls.length, 1);
});

test('saveSpotifyConfig preserves op:// references on disk when updating tokens', (t) => {
  clearOpSecretCache();
  t.after(() => {
    clearOpSecretCache();
    setOpSecretResolver(undefined);
  });

  const stored = mockConfig(t, {
    clientId: CLIENT_ID_REF,
    clientSecret: CLIENT_SECRET_REF,
    onePasswordAccount: 'my.1password.com',
  });

  setOpSecretResolver(
    () =>
      new Map([
        [CLIENT_ID_REF, 'resolved-client-id'],
        [CLIENT_SECRET_REF, 'resolved-client-secret'],
      ]),
  );

  const config = loadSpotifyConfig();
  config.accessToken = 'updated-access';
  config.refreshToken = 'updated-refresh';
  config.expiresAt = 9999999999999;
  saveSpotifyConfig(config);

  assert.equal(stored().clientId, CLIENT_ID_REF);
  assert.equal(stored().clientSecret, CLIENT_SECRET_REF);
  assert.equal(stored().onePasswordAccount, 'my.1password.com');
  assert.equal(stored().accessToken, 'updated-access');
  assert.equal(stored().refreshToken, 'updated-refresh');
});

test('token refresh uses resolved op:// credentials and preserves references on disk', async (t) => {
  clearOpSecretCache();
  t.after(() => {
    clearOpSecretCache();
    setOpSecretResolver(undefined);
  });

  const stored = mockConfig(t, {
    clientId: CLIENT_ID_REF,
    clientSecret: CLIENT_SECRET_REF,
    onePasswordAccount: 'my.1password.com',
    expiresAt: 1,
  });

  t.mock.method(console, 'error', () => {});
  setOpSecretResolver(
    () =>
      new Map([
        [CLIENT_ID_REF, 'op-client'],
        [CLIENT_SECRET_REF, 'op-secret'],
      ]),
  );

  mockHttp(t, [
    {
      url: 'https://accounts.spotify.com/api/token',
      method: 'POST',
      authorization: `Basic ${Buffer.from('op-client:op-secret').toString('base64')}`,
      form: { grant_type: 'refresh_token', refresh_token: 'test-refresh' },
      response: {
        access_token: 'fresh-access',
        refresh_token: 'fresh-refresh',
        expires_in: 3600,
      },
    },
    {
      url: 'me/player/devices',
      authorization: 'Bearer fresh-access',
      response: { devices: [] },
    },
  ]);

  assert.deepEqual(await spotifyFetch('me/player/devices'), { devices: [] });
  assert.equal(stored().clientId, CLIENT_ID_REF);
  assert.equal(stored().clientSecret, CLIENT_SECRET_REF);
  assert.equal(stored().accessToken, 'fresh-access');
  assert.equal(stored().refreshToken, 'fresh-refresh');
});

test('fresh access token skips 1Password lookup for client credentials', async (t) => {
  clearOpSecretCache();
  t.after(() => {
    clearOpSecretCache();
    setOpSecretResolver(undefined);
  });

  mockConfig(t, {
    clientId: CLIENT_ID_REF,
    clientSecret: CLIENT_SECRET_REF,
    onePasswordAccount: 'my.1password.com',
    accessToken: 'valid-access',
    refreshToken: 'valid-refresh',
    expiresAt: Date.now() + 3600000,
  });

  let resolverCalls = 0;
  setOpSecretResolver(() => {
    resolverCalls += 1;
    throw new Error('should not invoke 1Password when token is valid');
  });

  mockHttp(t, [
    {
      url: 'me/player/devices',
      authorization: 'Bearer valid-access',
      response: { devices: [] },
    },
  ]);

  assert.deepEqual(await spotifyFetch('me/player/devices'), { devices: [] });
  assert.equal(resolverCalls, 0);
});
