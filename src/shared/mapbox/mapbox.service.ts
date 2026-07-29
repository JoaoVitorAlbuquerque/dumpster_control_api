import { BadRequestException, Injectable } from '@nestjs/common';

type Feature = {
  id: string;
  place_name: string;
  relevance?: number;
  geometry: { coordinates: [number, number] }; // [lng, lat]
};

/** Used when a tenant has no `cityName` configured (the original single-tenant city). */
const DEFAULT_CITY = 'Moreira Sales Parana';

@Injectable()
export class MapboxService {
  /**
   * Resolves a free-form address into coordinates and a normalized address.
   * `city` biases the search to the tenant's municipality — without it every tenant
   * would be geocoded against the same city.
   */
  async geocode(address: string, city?: string) {
    const token = process.env.MAPBOX_TOKEN;
    if (!token) throw new Error('MAPBOX_TOKEN não configurado');

    const searchCity = city?.trim() || DEFAULT_CITY;

    const url =
      `https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(searchCity)}/${encodeURIComponent(address)}.json` +
      `?access_token=${token}&country=BR&limit=1&language=pt`;

    const res = await fetch(url);
    if (!res.ok) throw new BadRequestException(`Mapbox HTTP ${res.status}`);

    const data = await res.json();
    const f: Feature | undefined = data?.features?.[0];
    if (!f) throw new BadRequestException('Endereço não encontrado.');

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
