import { BadRequestException, Injectable } from '@nestjs/common';

type Feature = {
  id: string;
  place_name: string;
  relevance?: number;
  geometry: { coordinates: [number, number] }; // [lng, lat]
};

/** Used when a tenant has no `cityName` configured (the original single-tenant city). */
const DEFAULT_CITY = 'Moreira Sales Parana';

/** How many candidates to ask for, so one can be picked from inside the city. */
const CANDIDATES = 5;

export interface GeocodeOptions {
  city?: string;
  /** UF, e.g. "PR". Disambiguates homonymous cities. */
  state?: string;
  /** [lng, lat] of the city centre; ranks nearby matches first. */
  proximity?: [number, number] | null;
  /** Lets the caller prefer a candidate inside the tenant's boundary. */
  isInsideCity?: (lng: number, lat: number) => boolean | null;
}

@Injectable()
export class MapboxService {
  /**
   * Resolves a free-form address into coordinates and a normalized address.
   *
   * Street names repeat across cities ("Avenida das Orquídeas" exists in Curitiba and
   * in Moreira Sales), so asking Mapbox for a single best match returns whichever city
   * it ranks first nationally. Three things keep the answer in the tenant's city: the
   * city and UF are part of the search text, `proximity` ranks the city centre first,
   * and among several candidates the first one inside the boundary wins. When none is
   * inside, the top candidate is returned as-is — the caller then records
   * `insideCity = false`, which is the honest answer for a genuinely outside address.
   */
  async geocode(address: string, options: GeocodeOptions = {}) {
    const token = process.env.MAPBOX_TOKEN;
    if (!token) throw new Error('MAPBOX_TOKEN não configurado');

    const searchCity = options.city?.trim() || DEFAULT_CITY;
    const place = options.state
      ? `${searchCity}, ${options.state.trim()}`
      : searchCity;

    const params = new URLSearchParams({
      access_token: token,
      country: 'BR',
      limit: String(CANDIDATES),
      language: 'pt',
    });

    if (options.proximity) {
      params.set('proximity', options.proximity.join(','));
    }

    const url =
      `https://api.mapbox.com/geocoding/v5/mapbox.places/` +
      `${encodeURIComponent(`${address}, ${place}`)}.json?${params}`;

    const res = await fetch(url);
    if (!res.ok) throw new BadRequestException(`Mapbox HTTP ${res.status}`);

    const data = await res.json();
    const features: Feature[] = data?.features ?? [];
    if (features.length === 0) {
      throw new BadRequestException('Endereço não encontrado.');
    }

    const inside = options.isInsideCity
      ? features.find((f) =>
          options.isInsideCity(
            f.geometry.coordinates[0],
            f.geometry.coordinates[1],
          ),
        )
      : undefined;
    const f = inside ?? features[0];

    const [lng, lat] = f.geometry.coordinates;

    return {
      lat,
      lng,
      formatted: f.place_name,
      featureId: f.id,
      relevance: f.relevance ?? null,
    };
  }
}
