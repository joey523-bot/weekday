import { digest, retentionStart } from '../../_utils/push-monitor.js';
import { sameOrigin } from '../../_utils/recovery.js';

// A device can acknowledge one specific encrypted delivery without a logged-in tab.
// No user, installation, delivery ID, status or message text is accepted from the client.
export async function onRequestPost(c) {
  if (!sameOrigin(c)) return new Response(null,{status:403});
  const data = await c.request.json().catch(() => null);
  const now = Date.now();
  if (typeof data?.token !== 'string' || !/^[a-f0-9-]{36}$/.test(data.token) || !Number.isSafeInteger(data.received)
    || data.received > now + 60000 || data.received < retentionStart(now))
    return new Response(null,{status:400});
  await c.env.DB.prepare(`UPDATE push_events SET received=?,reported=?,receipt_hash=NULL
    WHERE receipt_hash=? AND received IS NULL AND attempted<=? AND attempted>=?`)
    .bind(Math.min(data.received,now),now,await digest(data.token),data.received + 60000,retentionStart(now)).run();
  return new Response(null,{status:204});
}
