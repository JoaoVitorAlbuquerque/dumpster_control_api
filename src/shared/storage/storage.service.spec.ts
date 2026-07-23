import { InternalServerErrorException } from '@nestjs/common';

import { StorageService } from './storage.service';

// No S3_BUCKET is configured in the test environment, so the service must fail closed.
describe('StorageService (unconfigured)', () => {
  const service = new StorageService();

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
