-- ESP8266 light controllers: one device token per board, linked to one appliance row.
-- The app's Light switch writes appliances.power_on; the board reads it through the
-- esp-device edge function and drives its relay. Only a SHA-256 of the token is stored.

CREATE TABLE public.esp_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  home_id UUID NOT NULL REFERENCES public.homes(id) ON DELETE CASCADE,
  appliance_id UUID NOT NULL REFERENCES public.appliances(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  relay_on BOOLEAN,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_esp_devices_home_id ON public.esp_devices(home_id);
ALTER TABLE public.esp_devices ENABLE ROW LEVEL SECURITY;

-- Owners can see their boards' status, but never the token hash.
REVOKE ALL ON public.esp_devices FROM anon, authenticated;
GRANT SELECT (id, home_id, appliance_id, name, relay_on, last_seen_at, created_at)
  ON public.esp_devices TO authenticated;

CREATE POLICY "esp_devices_select_own" ON public.esp_devices
  FOR SELECT USING (public.is_home_owner(home_id));
