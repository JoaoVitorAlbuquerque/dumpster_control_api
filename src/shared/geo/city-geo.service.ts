import { Injectable } from '@nestjs/common';
import booleanPointInPolygon from '@turf/boolean-point-in-polygon';
import { point } from '@turf/helpers';
import * as fs from 'fs';
import * as path from 'path';

@Injectable()
export class CityGeoService {
  private polygons: any[] = [];

  constructor() {
    const geoPath = path.join(
      process.cwd(),
      'src',
      'shared',
      'geo',
      'city.geojson',
    );

    try {
      const geojson = JSON.parse(fs.readFileSync(geoPath, 'utf-8'));
      this.polygons = CityGeoService.extractPolygons(geojson);
    } catch {
      this.polygons = [];
    }

    console.log(
      '[CityGeoService] default polygons loaded:',
      this.polygons.length,
    );
  }

  /** Normalizes any GeoJSON shape into a list of polygon Features. */
  static extractPolygons(geojson: any): any[] {
    if (!geojson) return [];

    if (
      geojson?.type === 'FeatureCollection' &&
      Array.isArray(geojson.features)
    ) {
      return geojson.features.filter(
        (f: any) =>
          f?.type === 'Feature' &&
          f?.geometry &&
          (f.geometry.type === 'Polygon' ||
            f.geometry.type === 'MultiPolygon') &&
          Array.isArray(f.geometry.coordinates),
      );
    }

    if (geojson?.type === 'Feature') {
      return [geojson];
    }

    if (geojson?.type === 'Polygon' || geojson?.type === 'MultiPolygon') {
      return [{ type: 'Feature', properties: {}, geometry: geojson }];
    }

    return [];
  }

  // turf usa [lng, lat]. Optionally validate against tenant-specific polygons.
  isInsideCity(lng: number, lat: number, polygons?: any[]): boolean {
    const polys = polygons && polygons.length ? polygons : this.polygons;
    const pt = point([lng, lat]);

    for (const poly of polys) {
      if (booleanPointInPolygon(pt, poly)) return true;
    }
    return false;
  }
}
