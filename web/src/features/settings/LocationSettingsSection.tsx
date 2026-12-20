import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2,
  ExternalLink,
  Loader2,
  LocateFixed,
  MapPin,
  Navigation,
  Search,
  Zap,
} from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { supabase } from '@/lib/supabase';
import type { Database } from '@/lib/database.types';
import {
  INDIAN_STATE_ZONES,
  buildGoogleMapsEmbedUrl,
  buildGoogleMapsOpenUrl,
  inferGridZone,
  parseGoogleMapsInput,
  reverseGeocodeCoords,
  searchLocations,
  type ResolvedHomeLocation,
} from './googleMapsLocation';

type HomeRow = Database['public']['Tables']['homes']['Row'];

interface LocationSettingsSectionProps {
  home: HomeRow | null | undefined;
  carbonIntensity: number | null;
}

export function LocationSettingsSection({ home, carbonIntensity }: LocationSettingsSectionProps) {
  const queryClient = useQueryClient();

  const [residentName, setResidentName] = useState(home?.resident_name ?? '');
  const [homeName, setHomeName] = useState(home?.name ?? '');
  const [country, setCountry] = useState(home?.country ?? 'India');
  const [stateName, setStateName] = useState(home?.state ?? 'Karnataka');
  const [city, setCity] = useState(home?.city ?? '');
  const [area, setArea] = useState(home?.area ?? '');
  const [address, setAddress] = useState(home?.address ?? '');
  const [latitude, setLatitude] = useState<number>(home?.latitude ?? 12.9716);
  const [longitude, setLongitude] = useState<number>(home?.longitude ?? 77.5946);
  const [gridZone, setGridZone] = useState<string>(home?.grid_zone ?? 'IN-KA');
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  // Google Maps Home connector state
  const [mapsQuery, setMapsQuery] = useState('');
  const [mapsBusy, setMapsBusy] = useState<'gps' | 'search' | null>(null);
  const [mapsError, setMapsError] = useState<string | null>(null);
  const [mapsConnectedMsg, setMapsConnectedMsg] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<ResolvedHomeLocation[]>([]);

  useEffect(() => {
    if (!home) return;
    setResidentName(home.resident_name ?? '');
    setHomeName(home.name ?? '');
    setCountry(home.country ?? 'India');
    setStateName(home.state ?? 'Karnataka');
    setCity(home.city ?? '');
    setArea(home.area ?? '');
    setAddress(home.address ?? '');
    setLatitude(home.latitude ?? 12.9716);
    setLongitude(home.longitude ?? 77.5946);
    setGridZone(home.grid_zone ?? 'IN-KA');
  }, [home]);

  const saveHomeMutation = useMutation({
    mutationFn: async (overrides?: Partial<ResolvedHomeLocation>) => {
      if (!supabase || !home) return;
      const nextCountry = overrides?.country ?? country;
      const nextState = overrides?.state ?? stateName;
      const nextCity = overrides?.city ?? city;
      const nextArea = overrides?.area ?? area;
      const nextAddress = overrides?.address ?? address;
      const nextLat = overrides?.latitude ?? latitude;
      const nextLng = overrides?.longitude ?? longitude;
      const nextZone = overrides?.grid_zone ?? inferGridZone(nextCountry, nextState, gridZone);

      const { error } = await supabase
        .from('homes')
        .update({
          resident_name: residentName,
          name: homeName,
          country: nextCountry,
          state: nextState,
          city: nextCity,
          area: nextArea,
          address: nextAddress,
          grid_zone: nextZone,
          latitude: nextLat,
          longitude: nextLng,
        })
        .eq('id', home.id);
      if (error) throw error;
    },
    onSuccess: () => {
      setSavedMsg('Home location synced across the app.');
      queryClient.invalidateQueries({ queryKey: ['home'] });
      queryClient.invalidateQueries({ queryKey: ['grid-status'] });
    },
  });

  const applyAndSyncResolvedLocation = async (loc: ResolvedHomeLocation) => {
    setCountry(loc.country);
    setStateName(loc.state);
    setCity(loc.city);
    setArea(loc.area);
    setAddress(loc.address);
    setLatitude(loc.latitude);
    setLongitude(loc.longitude);
    setGridZone(loc.grid_zone);
    setSearchResults([]);
    setMapsError(null);
    setMapsConnectedMsg(`Connected: ${loc.area}, ${loc.city} (${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)})`);

    try {
      await saveHomeMutation.mutateAsync(loc);
    } catch (err) {
      setMapsError(err instanceof Error ? err.message : 'Failed to save location.');
    }
  };

  const handleUseCurrentLocation = () => {
    setMapsError(null);
    setMapsConnectedMsg(null);
    setSearchResults([]);
    if (!('geolocation' in navigator)) {
      setMapsError('Location services are not supported in this browser.');
      return;
    }
    setMapsBusy('gps');
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const resolved = await reverseGeocodeCoords(pos.coords.latitude, pos.coords.longitude);
          await applyAndSyncResolvedLocation(resolved);
        } catch (err) {
          setMapsError(err instanceof Error ? err.message : 'Could not detect your address.');
        } finally {
          setMapsBusy(null);
        }
      },
      (geoErr) => {
        setMapsBusy(null);
        if (geoErr.code === geoErr.PERMISSION_DENIED) {
          setMapsError('Location permission denied. Allow location access in Safari/browser settings, or paste a Google Maps link below.');
        } else {
          setMapsError('Unable to get GPS fix. Try pasting your Google Maps link or searching your home address.');
        }
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 }
    );
  };

  const handleConnectGoogleMaps = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = mapsQuery.trim();
    if (!trimmed) return;
    setMapsError(null);
    setMapsConnectedMsg(null);
    setSearchResults([]);
    setMapsBusy('search');

    try {
      const parsed = parseGoogleMapsInput(trimmed);
      if (parsed.kind === 'coords') {
        const resolved = await reverseGeocodeCoords(parsed.lat, parsed.lng);
        await applyAndSyncResolvedLocation(resolved);
        return;
      }
      if (parsed.kind === 'short_link') {
        setMapsError(
          'Short maps.app.goo.gl links cannot be expanded in the browser. Open it once in a tab and copy the full google.com/maps/... URL (or search your address here).'
        );
        return;
      }
      const matches = await searchLocations(parsed.query);
      if (matches.length === 0) {
        setMapsError('No matching location found. Try including your area and city name, or paste coordinates.');
      } else if (matches.length === 1) {
        await applyAndSyncResolvedLocation(matches[0]!);
      } else {
        setSearchResults(matches);
      }
    } catch (err) {
      setMapsError(err instanceof Error ? err.message : 'Failed to connect Google Maps location.');
    } finally {
      setMapsBusy(null);
    }
  };

  const handleStateChange = (nextState: string) => {
    setStateName(nextState);
    const preset = INDIAN_STATE_ZONES[nextState];
    if (preset) {
      setGridZone(preset.zone);
    } else {
      setGridZone(inferGridZone(country, nextState, gridZone));
    }
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    setSavedMsg(null);
    saveHomeMutation.mutate(undefined);
  };

  const stateOptions = Array.from(
    new Set([stateName, ...Object.keys(INDIAN_STATE_ZONES)].filter(Boolean))
  );
  const countryOptions = Array.from(
    new Set([country, 'India', 'United States', 'Germany', 'United Kingdom'].filter(Boolean))
  );

  const inputClass =
    'h-10 px-3.5 rounded-xl bg-[#121314] border border-white/[0.08] text-[13px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-white/25 transition-colors';
  const selectClass =
    'h-10 px-3.5 rounded-xl bg-[#121314] border border-white/[0.08] text-[13px] text-white focus:outline-none focus:border-white/25 transition-colors';

  return (
    <div className="flex flex-col gap-5 max-w-4xl">
      {/* Connect Google Maps Home Location */}
      <Card variant="surface" className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
          <div>
            <h2 className="text-[15px] font-semibold text-white inline-flex items-center gap-2">
              <Navigation className="w-4 h-4 text-emerald-400" />
              <span>Connect Google Maps Home</span>
            </h2>
            <p className="text-xs text-neutral-400 mt-1">
              Use live GPS, paste your Google Maps home link, or search your address — your location updates automatically across the entire app.
            </p>
          </div>
          <button
            type="button"
            disabled={mapsBusy !== null}
            onClick={handleUseCurrentLocation}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-white hover:bg-neutral-200 text-black text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors shrink-0"
          >
            {mapsBusy === 'gps' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <LocateFixed className="w-3.5 h-3.5" />
            )}
            <span>{mapsBusy === 'gps' ? 'Detecting...' : 'Use my current location'}</span>
          </button>
        </div>

        <form onSubmit={handleConnectGoogleMaps} className="flex flex-col sm:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 text-neutral-500 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={mapsQuery}
              onChange={(e) => setMapsQuery(e.target.value)}
              placeholder="Paste Google Maps link, coordinates (12.9716, 77.5946), or search home address..."
              className="w-full h-10 pl-9 pr-3.5 rounded-xl bg-[#121314] border border-white/[0.08] text-[13px] text-white placeholder:text-neutral-500 focus:outline-none focus:border-white/25 transition-colors"
            />
          </div>
          <button
            type="submit"
            disabled={mapsBusy !== null || !mapsQuery.trim()}
            className="h-10 px-4 rounded-xl bg-white/[0.1] hover:bg-white/[0.16] border border-white/10 text-xs font-semibold text-white inline-flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors shrink-0"
          >
            {mapsBusy === 'search' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <MapPin className="w-3.5 h-3.5" />
            )}
            <span>Connect</span>
          </button>
        </form>

        {mapsError && (
          <p className="mt-3 text-xs text-rose-400 bg-rose-500/10 border border-rose-500/20 rounded-xl px-3 py-2">
            {mapsError}
          </p>
        )}

        {mapsConnectedMsg && (
          <p className="mt-3 text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 rounded-xl px-3 py-2 inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{mapsConnectedMsg}</span>
          </p>
        )}

        {searchResults.length > 0 && (
          <div className="mt-3 rounded-xl border border-white/[0.08] bg-[#121314] divide-y divide-white/[0.06] overflow-hidden">
            <div className="px-3.5 py-2 text-[11px] font-medium text-neutral-400">
              Select your home location
            </div>
            {searchResults.map((item, idx) => (
              <button
                key={`${item.latitude}-${item.longitude}-${idx}`}
                type="button"
                onClick={() => applyAndSyncResolvedLocation(item)}
                className="w-full text-left px-3.5 py-2.5 hover:bg-white/[0.06] transition-colors flex items-start justify-between gap-3 cursor-pointer"
              >
                <div className="min-w-0">
                  <p className="text-xs font-medium text-white truncate">
                    {item.area}, {item.city}
                  </p>
                  <p className="text-[11px] text-neutral-400 truncate mt-0.5">
                    {item.displayLabel}
                  </p>
                </div>
                <span className="text-[10.5px] font-medium text-white shrink-0 mt-0.5">
                  Select
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Live Embedded Google Maps Home Preview */}
        <div className="mt-4 rounded-2xl overflow-hidden border border-white/[0.08] bg-[#0e1014]">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 bg-white/[0.03] border-b border-white/[0.06]">
            <span className="text-[11px] text-neutral-300 inline-flex items-center gap-1.5 tabular-nums">
              <MapPin className="w-3 h-3 text-emerald-400" />
              <span>
                {latitude.toFixed(5)}° N, {longitude.toFixed(5)}° E
              </span>
            </span>
            <a
              href={buildGoogleMapsOpenUrl(latitude, longitude)}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] text-white/80 hover:text-white inline-flex items-center gap-1 transition-colors"
            >
              <span>Open in Google Maps</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
          <iframe
            title="Google Maps Home Location"
            src={buildGoogleMapsEmbedUrl(latitude, longitude)}
            className="w-full h-52 border-0"
            loading="lazy"
            referrerPolicy="no-referrer-when-downgrade"
          />
        </div>
      </Card>

      {/* Home details & location */}
      <Card variant="surface" className="p-6">
        <div className="flex items-start justify-between gap-3 mb-6">
          <div>
            <h2 className="text-[15px] font-semibold text-white">Home details &amp; location</h2>
            <p className="text-xs text-neutral-400 mt-1">
              Configure your home location, resident details, and local electricity grid connection.
            </p>
          </div>
          {gridZone && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-xs font-medium shrink-0">
              {country === 'India' && <span>🇮🇳</span>}
              <span>{gridZone}</span>
            </span>
          )}
        </div>

        <form onSubmit={handleSave} className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-4">
          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            Resident name
            <input
              value={residentName}
              onChange={(e) => setResidentName(e.target.value)}
              className={inputClass}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            Home name
            <input
              value={homeName}
              onChange={(e) => setHomeName(e.target.value)}
              className={inputClass}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            Country
            <select
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              className={selectClass}
            >
              {countryOptions.map((c) => (
                <option key={c} value={c}>
                  {c === 'India' ? '🇮🇳 India' : c === 'United States' ? '🇺🇸 United States' : c === 'Germany' ? '🇩🇪 Germany' : c === 'United Kingdom' ? '🇬🇧 United Kingdom' : c}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            State / Province
            <select
              value={stateName}
              onChange={(e) => handleStateChange(e.target.value)}
              className={selectClass}
            >
              {stateOptions.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            City / Region
            <input
              value={city}
              onChange={(e) => setCity(e.target.value)}
              className={inputClass}
            />
          </label>

          <label className="flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            Colony / Area name
            <input
              value={area}
              onChange={(e) => setArea(e.target.value)}
              className={inputClass}
            />
          </label>

          <label className="sm:col-span-2 flex flex-col gap-1.5 text-[11.5px] font-medium text-neutral-400">
            Home address
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              className={inputClass}
            />
          </label>

          <div className="sm:col-span-2 flex items-center justify-between pt-4 mt-1 border-t border-white/[0.06]">
            <span className="text-xs text-neutral-400">
              {savedMsg ?? 'Changes update local grid emissions automatically.'}
            </span>
            <button
              type="submit"
              disabled={saveHomeMutation.isPending}
              className="px-5 py-2 rounded-full bg-white hover:bg-neutral-200 text-black text-xs font-semibold cursor-pointer disabled:opacity-50 transition-colors"
            >
              Save details
            </button>
          </div>
        </form>
      </Card>

      {/* Grid-zone & carbon-intensity summary card */}
      <Card variant="surface" className="px-6 py-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-base shrink-0">
            {home?.country === 'India' ? '🇮🇳' : <MapPin className="w-4 h-4 text-emerald-400" />}
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-white">{home?.name ?? 'Home'}</span>
              {home?.resident_name && (
                <span className="px-2 py-0.5 rounded-full bg-white/[0.08] text-[11px] text-neutral-300">
                  {home.resident_name}
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-400 inline-flex items-center gap-1 mt-0.5">
              <MapPin className="w-3 h-3 text-emerald-400 shrink-0" />
              <span>
                {home ? `${home.city}, ${home.state}, ${home.country}` : 'Location not set'}
              </span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-8">
          <div>
            <p className="text-[10px] uppercase tracking-wider text-neutral-500">GRID ZONE</p>
            <p className="text-xs font-semibold text-white mt-0.5">
              {home ? `${home.state} (${home.grid_zone})` : '—'}
            </p>
          </div>
          <div>
            <p className="text-[10px] uppercase tracking-wider text-neutral-500">CARBON INTENSITY</p>
            <p className="text-xs font-semibold text-emerald-400 inline-flex items-center gap-1 tabular-nums mt-0.5">
              <Zap className="w-3.5 h-3.5" />
              {carbonIntensity !== null ? `${Math.round(carbonIntensity)} gCO₂/kWh` : 'Data unavailable'}
            </p>
          </div>
        </div>
      </Card>
    </div>
  );
}
