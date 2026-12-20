/**
 * Google Maps home location parser, geocoder, and grid-zone mapper.
 * Supports:
 * - Browser GPS ("Use my current location")
 * - Pasting any Google Maps URL (@lat,lng, !3d...!4d..., ?q=lat,lng) or raw "lat, lng"
 * - Searching any home address / neighbourhood / city
 */

export interface ResolvedHomeLocation {
  latitude: number;
  longitude: number;
  country: string;
  state: string;
  city: string;
  area: string;
  address: string;
  grid_zone: string;
  displayLabel: string;
}

export const INDIAN_STATE_ZONES: Record<string, { zone: string; lat: number; lng: number }> = {
  Karnataka: { zone: 'IN-KA', lat: 12.9716, lng: 77.5946 },
  Maharashtra: { zone: 'IN-MH', lat: 19.076, lng: 72.8777 },
  'Tamil Nadu': { zone: 'IN-TN', lat: 13.0827, lng: 80.2707 },
  Telangana: { zone: 'IN-TG', lat: 17.385, lng: 78.4867 },
  'Andhra Pradesh': { zone: 'IN-AP', lat: 16.5062, lng: 80.648 },
  Kerala: { zone: 'IN-KL', lat: 9.9312, lng: 76.2673 },
  Delhi: { zone: 'IN-DL', lat: 28.6139, lng: 77.209 },
  Gujarat: { zone: 'IN-GJ', lat: 23.0225, lng: 72.5714 },
  Rajasthan: { zone: 'IN-RJ', lat: 26.9124, lng: 75.7873 },
  'Uttar Pradesh': { zone: 'IN-UP', lat: 26.8467, lng: 80.9462 },
  'West Bengal': { zone: 'IN-WB', lat: 22.5726, lng: 88.3639 },
  'Madhya Pradesh': { zone: 'IN-MP', lat: 23.2599, lng: 77.4126 },
  Punjab: { zone: 'IN-PB', lat: 30.7333, lng: 76.7794 },
  Haryana: { zone: 'IN-HR', lat: 28.4595, lng: 77.0266 },
  Goa: { zone: 'IN-GA', lat: 15.4909, lng: 73.8278 },
  Odisha: { zone: 'IN-OR', lat: 20.2961, lng: 85.8245 },
  Bihar: { zone: 'IN-BR', lat: 25.5941, lng: 85.1376 },
  Assam: { zone: 'IN-AS', lat: 26.1445, lng: 91.7362 },
};

export function inferGridZone(country: string, state: string, fallback = 'IN-KA'): string {
  const cleanState = state.trim().toLowerCase();
  for (const [name, info] of Object.entries(INDIAN_STATE_ZONES)) {
    if (cleanState === name.toLowerCase() || cleanState.includes(name.toLowerCase())) {
      return info.zone;
    }
  }
  const cleanCountry = country.trim().toLowerCase();
  if (cleanCountry === 'india' || cleanCountry === 'in') return 'IN';
  if (cleanCountry.includes('united states') || cleanCountry === 'usa') return 'US';
  if (cleanCountry.includes('united kingdom') || cleanCountry === 'uk') return 'GB';
  if (cleanCountry.includes('germany')) return 'DE';
  return fallback;
}

export type ParsedMapsInput =
  | { kind: 'coords'; lat: number; lng: number }
  | { kind: 'short_link'; url: string }
  | { kind: 'search'; query: string };

function validLatLng(lat: number, lng: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
}

/**
 * Extracts exact coordinates from a Google Maps URL or raw coordinate pair,
 * or falls back to an address/place search query.
 */
export function parseGoogleMapsInput(raw: string): ParsedMapsInput {
  const input = raw.trim();

  // 1. Google Maps exact pin format: !3d<lat>!4d<lng>
  const pinMatch = input.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/);
  if (pinMatch) {
    const lat = Number(pinMatch[1]);
    const lng = Number(pinMatch[2]);
    if (validLatLng(lat, lng)) return { kind: 'coords', lat, lng };
  }

  // 2. Google Maps viewport format: @<lat>,<lng>
  const atMatch = input.match(/@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/);
  if (atMatch) {
    const lat = Number(atMatch[1]);
    const lng = Number(atMatch[2]);
    if (validLatLng(lat, lng)) return { kind: 'coords', lat, lng };
  }

  // 3. Query param format: ?q=lat,lng | &ll=lat,lng | &query=lat,lng | &destination=lat,lng
  const queryCoordMatch = input.match(/[?&](?:q|ll|query|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i);
  if (queryCoordMatch) {
    const lat = Number(queryCoordMatch[1]);
    const lng = Number(queryCoordMatch[2]);
    if (validLatLng(lat, lng)) return { kind: 'coords', lat, lng };
  }

  // 4. Shortened Google Maps share links (maps.app.goo.gl or goo.gl/maps)
  if (/^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(input)) {
    return { kind: 'short_link', url: input };
  }

  // 5. Place name inside a Google Maps /maps/place/<Place+Name>/ URL
  const placeMatch = input.match(/\/maps\/place\/([^/@?]+)/i);
  if (placeMatch) {
    const decoded = decodeURIComponent(placeMatch[1]!.replace(/\+/g, ' ')).trim();
    if (decoded) return { kind: 'search', query: decoded };
  }

  // 6. Plain coordinates: "12.9716, 77.5946"
  const rawCoordMatch = input.match(/^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/);
  if (rawCoordMatch) {
    const lat = Number(rawCoordMatch[1]);
    const lng = Number(rawCoordMatch[2]);
    if (validLatLng(lat, lng)) return { kind: 'coords', lat, lng };
  }

  return { kind: 'search', query: input };
}

interface NominatimAddress {
  house_number?: string;
  road?: string;
  neighbourhood?: string;
  suburb?: string;
  quarter?: string;
  residential?: string;
  city_district?: string;
  city?: string;
  town?: string;
  village?: string;
  county?: string;
  state_district?: string;
  state?: string;
  country?: string;
  postcode?: string;
}

interface NominatimItem {
  lat: string;
  lon: string;
  display_name?: string;
  address?: NominatimAddress;
}

function normalizeNominatimItem(item: NominatimItem, fallbackLat?: number, fallbackLng?: number): ResolvedHomeLocation {
  const lat = Number(item.lat ?? fallbackLat ?? 12.9716);
  const lng = Number(item.lon ?? fallbackLng ?? 77.5946);
  const addr = item.address ?? {};

  const country = addr.country ?? 'India';
  const state = addr.state ?? addr.state_district ?? 'Karnataka';
  const city =
    addr.city ??
    addr.town ??
    addr.village ??
    addr.state_district ??
    addr.county ??
    state;
  const area =
    addr.neighbourhood ??
    addr.suburb ??
    addr.quarter ??
    addr.residential ??
    addr.city_district ??
    city;

  const streetParts = [addr.house_number, addr.road, area].filter(Boolean);
  const address =
    streetParts.length > 0
      ? streetParts.join(', ')
      : item.display_name?.split(',').slice(0, 3).join(',').trim() || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

  return {
    latitude: Number(lat.toFixed(6)),
    longitude: Number(lng.toFixed(6)),
    country,
    state,
    city,
    area,
    address,
    grid_zone: inferGridZone(country, state),
    displayLabel: item.display_name ?? `${area}, ${city}, ${state}`,
  };
}

export async function reverseGeocodeCoords(lat: number, lng: number): Promise<ResolvedHomeLocation> {
  try {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      lat
    )}&lon=${encodeURIComponent(lng)}&addressdetails=1&zoom=18`;
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as NominatimItem;
    return normalizeNominatimItem(data, lat, lng);
  } catch {
    return {
      latitude: Number(lat.toFixed(6)),
      longitude: Number(lng.toFixed(6)),
      country: 'India',
      state: 'Karnataka',
      city: 'Bengaluru',
      area: 'Home Pin',
      address: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
      grid_zone: 'IN-KA',
      displayLabel: `${lat.toFixed(5)}, ${lng.toFixed(5)}`,
    };
  }
}

export async function searchLocations(query: string): Promise<ResolvedHomeLocation[]> {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
    query
  )}&addressdetails=1&limit=5`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error('Unable to search address right now.');
  const items = (await res.json()) as NominatimItem[];
  return items.map((item) => normalizeNominatimItem(item));
}

export function buildGoogleMapsEmbedUrl(lat: number, lng: number): string {
  return `https://maps.google.com/maps?q=${lat},${lng}&t=k&z=17&output=embed`;
}

export function buildGoogleMapsOpenUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/@${lat},${lng},18z/data=!3m1!1e3`;
}
