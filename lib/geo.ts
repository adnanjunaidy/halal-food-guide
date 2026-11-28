const R = 6371000;

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function bbox(lat: number, lon: number, radiusM: number) {
  const dLat = (radiusM / R) * (180 / Math.PI);
  const dLon = dLat / Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon };
}

export const MIN_RADIUS_M = 500;
export const MAX_RADIUS_M = 25000;

export function parseCircle(params: URLSearchParams) {
  const lat = Number(params.get("lat"));
  const lon = Number(params.get("lon"));
  const radius = Number(params.get("radius"));
  if (
    !Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(radius) ||
    Math.abs(lat) > 90 || Math.abs(lon) > 180
  ) {
    return null;
  }
  return { lat, lon, radiusM: Math.min(MAX_RADIUS_M, Math.max(MIN_RADIUS_M, radius)) };
}

export const USER_AGENT = "HalalFoodGuide/0.1 (personal local tool)";
