import { apiError, isStateConflict, isStateCorruption, RevoService } from './revo-service';
import { D1StateStore, type D1Database } from './d1-store';
export type { D1Database } from './d1-store';

export interface D1Environment {
  REVO_DB?: D1Database;
}

function isApiPath(path: string): boolean {
  return path === '/api' || path.startsWith('/api/');
}

export async function handleD1Request(request: Request, env: D1Environment): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/api';
  if (!isApiPath(path)) return apiError('not found', 404);
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin) return apiError('cross-origin request rejected', 403);
  const db = env.REVO_DB;
  if (!db) return apiError('REVO_DB D1 binding is not configured', 503, 'CONFIGURATION_ERROR');

  try {
    const store = new D1StateStore(db);
    const loaded = await store.load();
    const service = new RevoService(loaded.state, state => store.save(loaded, state), store.loginLimiter());
    return await service.fetch(request);
  } catch (error) {
    if (isStateConflict(error)) return apiError('状态已被其他请求更新，请刷新后重试', 409, 'STATE_CONFLICT');
    if (isStateCorruption(error)) return apiError('Revo 持久化状态损坏，未修改现有数据；请检查 D1 数据完整性', 500, 'STATE_CORRUPT');
    return apiError('Revo 持久化暂时不可用，请稍后重试', 500, 'STORAGE_ERROR');
  }
}
