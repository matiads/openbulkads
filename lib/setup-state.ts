import { createHash, timingSafeEqual } from 'node:crypto';
import { MetaError } from '@/lib/meta-core';

export type QueryablePool = {
  query: (queryText: string) => Promise<{ rows: Array<{ count: number }> }>;
};

export async function isSetupRequired(pool?: QueryablePool): Promise<boolean> {
  let activePool = pool;
  if (!activePool) {
    const { authPool } = await import('@/lib/auth');
    activePool = authPool;
  }
  const result = await activePool.query(
    'SELECT count(*)::int as count FROM "user"'
  );
  return (result.rows[0]?.count ?? 0) === 0;
}

// The installer prints a one-time code in the /setup link, so reaching the address is not enough to
// become the administrator. Installs without SETUP_CODE keep the open first run.
export function assertSetupCode(given: unknown, expected = process.env.SETUP_CODE): void {
  if (!expected) return;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (typeof given !== 'string' || !timingSafeEqual(digest(given.trim()), digest(expected))) {
    throw new MetaError('El código de instalación no es correcto. Abrí el enlace completo que mostró el instalador.', 403);
  }
}

export async function assertSetupAllowed(pool?: QueryablePool): Promise<void> {
  const required = await isSetupRequired(pool);
  if (!required) {
    throw new MetaError('La configuración inicial ya fue completada.', 403);
  }
}
