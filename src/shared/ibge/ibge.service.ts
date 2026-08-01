import { Injectable, ServiceUnavailableException } from '@nestjs/common';

const BASE_URL = 'https://servicodados.ibge.gov.br';
const TIMEOUT_MS = 15_000;
/** Locality lists barely change; a long TTL keeps the picker instant and cheap. */
const LIST_TTL_MS = 24 * 60 * 60 * 1000;

export interface IbgeState {
  id: number;
  sigla: string;
  nome: string;
}

export interface IbgeMunicipality {
  id: string;
  nome: string;
  uf: string | null;
}

interface CacheEntry<T> {
  value: T;
  cachedAt: number;
}

/**
 * Thin client over the IBGE public APIs — the authoritative source for Brazilian
 * municipal boundaries. Importing from here is what lets a prefeitura be onboarded
 * without anyone hunting down a shapefile.
 */
@Injectable()
export class IbgeService {
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  async listStates(): Promise<IbgeState[]> {
    return this.cached('states', async () => {
      const states = await this.get<any[]>(
        '/api/v1/localidades/estados?orderBy=nome',
      );

      return states.map((s) => ({ id: s.id, sigla: s.sigla, nome: s.nome }));
    });
  }

  async listMunicipalities(uf: string): Promise<IbgeMunicipality[]> {
    const code = uf.trim().toUpperCase();

    return this.cached(`municipalities:${code}`, async () => {
      const municipalities = await this.get<any[]>(
        `/api/v1/localidades/estados/${encodeURIComponent(code)}/municipios`,
      );

      return municipalities.map((m) => ({
        id: String(m.id),
        nome: m.nome,
        uf: code,
      }));
    });
  }

  async findMunicipality(ibgeCode: string): Promise<IbgeMunicipality | null> {
    try {
      const municipality = await this.get<any>(
        `/api/v1/localidades/municipios/${encodeURIComponent(ibgeCode)}`,
      );

      if (!municipality?.id) {
        return null;
      }

      return {
        id: String(municipality.id),
        nome: municipality.nome,
        uf: extractUf(municipality),
      };
    } catch {
      // The name/UF are a convenience on top of the boundary import; not finding
      // them must not abort the import itself.
      return null;
    }
  }

  /**
   * Official municipal mesh as GeoJSON. `qualidade=maxima` is the full-resolution
   * boundary — tens of KB even for large capitals, and it gets simplified before
   * being stored anyway.
   */
  async fetchMunicipalityBoundary(ibgeCode: string): Promise<unknown> {
    return this.get<unknown>(
      `/api/v3/malhas/municipios/${encodeURIComponent(ibgeCode)}` +
        '?formato=application/vnd.geo+json&qualidade=maxima',
    );
  }

  private async cached<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key) as CacheEntry<T> | undefined;

    if (hit && Date.now() - hit.cachedAt < LIST_TTL_MS) {
      return hit.value;
    }

    const value = await load();
    this.cache.set(key, { value, cachedAt: Date.now() });

    return value;
  }

  private async get<T>(path: string): Promise<T> {
    let response: Response;

    try {
      response = await fetch(`${BASE_URL}${path}`, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: { Accept: 'application/json' },
      });
    } catch (error: any) {
      throw new ServiceUnavailableException(
        `Não foi possível consultar o IBGE: ${error?.message ?? 'falha de rede'}.`,
      );
    }

    if (!response.ok) {
      throw new ServiceUnavailableException(
        `O IBGE respondeu ${response.status} para esta consulta.`,
      );
    }

    try {
      return (await response.json()) as T;
    } catch {
      throw new ServiceUnavailableException(
        'O IBGE devolveu uma resposta inesperada.',
      );
    }
  }
}

/** The UF hangs off different branches depending on the municipality record. */
function extractUf(municipality: any): string | null {
  return (
    municipality?.microrregiao?.mesorregiao?.UF?.sigla ??
    municipality?.['regiao-imediata']?.['regiao-intermediaria']?.UF?.sigla ??
    null
  );
}
