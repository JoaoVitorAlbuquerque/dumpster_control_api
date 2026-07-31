import { InternalServerErrorException } from '@nestjs/common';

import { env } from '../config/env';
import { StorageService } from './storage.service';

describe('StorageService (unconfigured)', () => {
  let service: StorageService;

  beforeAll(() => {
    // Both buckets are configured independently and either one builds the client,
    // so "unconfigured" means neither is set.
    jest.spyOn(env, 'isStorageConfigured', 'get').mockReturnValue(false);
    jest.spyOn(env, 'isPublicStorageConfigured', 'get').mockReturnValue(false);
    service = new StorageService();
  });

  afterAll(() => {
    jest.restoreAllMocks();
  });

  it('reports itself as not configured', () => {
    expect(service.isConfigured).toBe(false);
  });

  it('throws a clear error when putObject is used without config', async () => {
    await expect(
      service.putObject('k', Buffer.from('x'), 'text/plain'),
    ).rejects.toBeInstanceOf(InternalServerErrorException);
  });

  it('throws a clear error when getDownloadUrl is used without config', async () => {
    await expect(service.getDownloadUrl('k')).rejects.toBeInstanceOf(
      InternalServerErrorException,
    );
  });
});
