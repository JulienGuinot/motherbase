import { Router, type Request, type Response } from 'express';
import { verifyHubSignature } from '../../lib/webhook-signature';
import type { LogBuffer } from '../../lib/log-buffer';
import { decide, type PreviewConfig, type PreviewService } from '../services/preview.service';

interface Deps {
  previews: Pick<PreviewService, 'enabled' | 'handle'>;
  config: PreviewConfig;
  logs?: LogBuffer;
}

/**
 * GitHub's `pull_request` deliveries.
 *
 * Unlike every other Console route this one has no session: GitHub has no
 * account here. It is authenticated by the HMAC signature over the raw body.
 * The parsed object would not do: re-serialised, it is not the bytes signed.
 */
export function previewRouter({ previews, config, logs }: Deps): Router {
  const r = Router();

  r.post('/github', (req: Request, res: Response) => {
    if (!previews.enabled) return res.status(404).json({ ok: false, message: 'pull request branches are off' });

    const raw = (req as Request & { rawBody?: Buffer }).rawBody ?? Buffer.from('');
    if (!verifyHubSignature(raw, String(req.headers['x-hub-signature-256'] ?? ''), config.secret)) {
      logs?.push({ level: 'warn', source: 'preview', message: 'rejected a webhook with an invalid signature' });
      return res.status(401).json({ ok: false, message: 'invalid signature' });
    }

    const event = String(req.headers['x-github-event'] ?? '');
    if (event === 'ping') return res.json({ ok: true, pong: true });
    if (event !== 'pull_request') return res.json({ ok: true, ignored: `event ${event || 'unknown'}` });

    const decision = decide(req.body, config.repos);
    if (decision.action === 'ignore') return res.json({ ok: true, ignored: decision.reason });

    // Not awaited: a stack takes minutes to come up, and GitHub would give up on
    // the delivery long before. `handle` logs its own failures.
    void previews.handle(decision);
    return res.json({ ok: true, action: decision.action, project: decision.parent });
  });

  return r;
}
