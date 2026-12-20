import { corsHeaders, jsonResponse } from '../_shared/cors.ts';
import { createServiceClient } from '../_shared/auth.ts';

// Board-facing endpoint for the ESP8266 light controllers.
// Auth is the per-board device token in the X-Device-Token header, not a user session.
// The board POSTs its relay state ({"relay_on": true|false}) and receives power_on: true when
// the app's switch for its appliance is on, or while its home is sharing energy.

async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function isRunning(startIso: string, durationMin: number, now: number): boolean {
  const start = Date.parse(startIso);
  return now >= start && now < start + durationMin * 60_000;
}

// A home is sharing while one of its offers is within its duration and not cancelled
// (neighbours are simulated, so offers stay 'pending'), or while a neighbour's request
// that it accepted is within its time window.
async function isSharing(
  service: ReturnType<typeof createServiceClient>,
  homeId: string,
  now: number,
): Promise<boolean> {
  const [offers, requests] = await Promise.all([
    service
      .from('share_offers')
      .select('created_at, duration_min')
      .eq('home_id', homeId)
      .in('status', ['pending', 'accepted'])
      .order('created_at', { ascending: false })
      .limit(20),
    service
      .from('share_requests')
      .select('start_at, duration_min')
      .eq('target_home_id', homeId)
      .eq('direction', 'incoming')
      .eq('status', 'accepted')
      .order('start_at', { ascending: false })
      .limit(20),
  ]);
  if (offers.error) throw offers.error;
  if (requests.error) throw requests.error;
  return (
    (offers.data ?? []).some((o) => isRunning(o.created_at, o.duration_min, now)) ||
    (requests.data ?? []).some((r) => isRunning(r.start_at, r.duration_min, now))
  );
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed' }, 405);

  const token = req.headers.get('x-device-token') ?? '';
  if (token.length < 32) return jsonResponse({ error: 'Unauthorized' }, 401);

  try {
    const service = createServiceClient();
    const tokenHash = await sha256Hex(token);

    const { data: device, error: deviceErr } = await service
      .from('esp_devices')
      .select('id, appliance_id')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (deviceErr) throw deviceErr;
    if (!device) return jsonResponse({ error: 'Unauthorized' }, 401);

    let relayOn: boolean | null = null;
    try {
      const body = await req.json();
      if (typeof body?.relay_on === 'boolean') relayOn = body.relay_on;
    } catch {
      // Empty or non-JSON body: treat the call as a plain poll.
    }

    const { data: appliance, error: applianceErr } = await service
      .from('appliances')
      .select('name, power_on, home_id')
      .eq('id', device.appliance_id)
      .single();
    if (applianceErr || !appliance) return jsonResponse({ error: 'Appliance not found' }, 404);

    const nowIso = new Date().toISOString();
    const { error: updateErr } = await service
      .from('esp_devices')
      .update({
        last_seen_at: nowIso,
        ...(relayOn === null ? {} : { relay_on: relayOn }),
      })
      .eq('id', device.id);
    if (updateErr) throw updateErr;

    const sharing = await isSharing(service, appliance.home_id, Date.parse(nowIso));

    return jsonResponse({
      appliance: appliance.name,
      power_on: appliance.power_on || sharing,
      server_time: nowIso,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Device sync failed';
    return jsonResponse({ error: message }, 500);
  }
});
