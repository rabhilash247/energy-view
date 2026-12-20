// Lets `node --test` run the app's TypeScript as it is: resolves extensionless imports
// and the "@/" and "@shared/" aliases, and swaps browser and server libraries for small
// stand-ins from tests/stubs so no test touches the network.
import { registerHooks } from 'node:module';

const root = new URL('../', import.meta.url);
const web = new URL('web/', root);
const stub = (name) => new URL(`tests/stubs/${name}.mjs`, root).href;

const STUBS = {
  react: stub('react'),
  '@tanstack/react-query': stub('react-query'),
  '@/lib/supabase': stub('web-supabase'),
  '@/app/AuthProvider': stub('auth-provider'),
  'https://esm.sh/@supabase/supabase-js@2.49.4': stub('edge-supabase'),
};
const FROM_WEB_NODE_MODULES = new Set(['zod']);
const SUFFIXES = ['.ts', '.tsx', '/index.ts'];

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (STUBS[specifier]) return { url: STUBS[specifier], shortCircuit: true };
    if (FROM_WEB_NODE_MODULES.has(specifier)) {
      return nextResolve(specifier, { ...context, parentURL: new URL('package.json', web).href });
    }
    let target = specifier;
    if (target.startsWith('@/')) target = new URL(`src/${target.slice(2)}`, web).href;
    else if (target.startsWith('@shared/')) target = new URL(`shared/${target.slice(8)}`, root).href;

    try {
      return nextResolve(target, context);
    } catch (error) {
      if (!target.startsWith('.') && !target.startsWith('file:')) throw error;
      for (const suffix of SUFFIXES) {
        try {
          return nextResolve(target + suffix, context);
        } catch {
          // try the next suffix
        }
      }
      throw error;
    }
  },
});
