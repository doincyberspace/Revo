import { emptyState, type State } from './types';
import { apiError, createMemoryLoginLimiter, RevoService } from './revo-service';

interface Env {
  REVO_STATE: any;
  ASSETS: any;
}

export class RevoState {
  private readonly ctx: any;
  private cache: State | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private readonly loginLimiter = createMemoryLoginLimiter();

  constructor(ctx: any) {
    this.ctx = ctx;
  }

  async fetch(request: Request): Promise<Response> {
    const next = this.queue.then(() => this.handle(request), () => this.handle(request));
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async handle(request: Request): Promise<Response> {
    const stored = this.cache ?? await this.ctx.storage.get<State>('state') ?? emptyState();
    const initial = structuredClone(stored);
    const service = new RevoService(initial, async (nextState) => {
      // Update the local snapshot only after durable storage accepts the save.
      await this.ctx.storage.put('state', nextState);
      this.cache = structuredClone(nextState);
    }, this.loginLimiter);
    return service.fetch(request);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return apiError('cross-origin request rejected', 403);
      const stub = env.REVO_STATE.get(env.REVO_STATE.idFromName('singleton'));
      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
};
