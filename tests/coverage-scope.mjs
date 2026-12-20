// Which files count towards coverage: all backend and logic TypeScript, minus this list.
// React screens (.tsx) are user interface and are not counted either.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, relative } from 'node:path';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));

const FOLDERS = ['supabase/functions', 'shared/schemas', 'web/src/services', 'web/src/features', 'web/src/lib'];

export const EXCLUDED = {
  'web/src/features/community/colony3d/houseBuilder.ts': '3D house geometry',
  'web/src/features/community/colony3d/houseDioramas.ts': '3D house geometry',
  'web/src/features/community/colony3d/textures.ts': '3D textures drawn on a canvas',
  'web/src/features/community/colony3d/types.ts': 'type declarations',
  'web/src/services/wallet/types.ts': 'type declarations',
  'web/src/services/wallet/walletService.ts': 'interface only',
  'web/src/lib/database.types.ts': 'generated from the database',
  'web/src/lib/i18n/translations.ts': 'table of translated text',
  'web/src/lib/i18n/index.ts': 're-exports a React component',
  'web/src/lib/supabase.ts': 'client setup, replaced by a fake in tests',
};

export function filesInScope() {
  return FOLDERS.flatMap((folder) =>
    readdirSync(join(ROOT, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /(?<!\.test|\.d)\.ts$/.test(entry.name))
      .map((entry) => relative(ROOT, join(entry.parentPath, entry.name)).replaceAll('\\', '/')),
  )
    .filter((file) => !(file in EXCLUDED))
    .sort();
}
