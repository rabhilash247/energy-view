// Loads the real edge functions in Node with a fake Deno, database and internet.
import { createFakeDb } from './fake-supabase.mjs';

export const env = {};
const handlers = new Map();
let served = null;

globalThis.Deno = {
  env: { get: (name) => env[name] },
  serve: (handler) => {
    served = handler;
  },
};

export const calls = [];
let routes = [];

// Any request a test did not expect fails, so nothing reaches the real internet.
globalThis.fetch = async (input, init = {}) => {
  const url = String(input);
  calls.push({ url, init });
  const route = routes.find(([part]) => url.includes(part));
  if (!route) throw new Error(`Unexpected network call: ${url}`);
  const [, respond] = route;
  const reply = typeof respond === 'function' ? respond(url, init) : respond;
  return reply instanceof Response ? reply : new Response(JSON.stringify(reply), { status: 200 });
};

export const reply = (status, body = {}) => new Response(JSON.stringify(body), { status });

export function mockInternet(next) {
  routes = Object.entries(next);
  calls.length = 0;
}

export async function loadFunction(name) {
  if (!handlers.has(name)) {
    served = null;
    await import(`../../supabase/functions/${name}/index.ts`);
    handlers.set(name, served);
  }
  return handlers.get(name);
}

export const USER = { id: '00000000-0000-4000-8000-000000000001', email: 'resident@example.test' };
export const HOME_ID = '11111111-1111-4111-8111-111111111111';

export const HOME = {
  id: HOME_ID,
  owner_id: USER.id,
  name: 'Blue House',
  city: 'Bengaluru',
  area: 'Test Layout',
  latitude: 12.97,
  longitude: 77.59,
  grid_zone: 'IN-KA',
  solar_capacity_kw: 5,
};

// A fresh database with one signed-in user and every environment secret reset.
export async function setup(seed = {}, functionNames = []) {
  for (const name of Object.keys(env)) delete env[name];
  Object.assign(env, {
    SUPABASE_URL: 'https://fake.supabase.test',
    SUPABASE_ANON_KEY: 'anon-test',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test',
  });
  const db = createFakeDb({ homes: [HOME], ...seed });
  db.addUser('user-token', USER);
  globalThis.__fakeDb = db;
  for (const name of functionNames) db.functions.set(name, await loadFunction(name));
  mockInternet({});
  return db;
}

export async function call(name, body, { token = 'user-token', headers = {}, method = 'POST' } = {}) {
  const handler = await loadFunction(name);
  const response = await handler(
    new Request(`https://fake.supabase.test/functions/v1/${name}`, {
      method,
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
      body: method === 'POST' ? JSON.stringify(body ?? {}) : undefined,
    }),
  );
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // plain text reply, such as the CORS preflight
  }
  return { status: response.status, body: json, text };
}
