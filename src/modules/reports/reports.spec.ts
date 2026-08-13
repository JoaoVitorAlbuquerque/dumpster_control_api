import { randomUUID } from 'node:crypto';

import { ConflictException, NotFoundException } from '@nestjs/common';
import { Role } from '@prisma/client';

import { ReportsQueue } from 'src/queues/reports.queue';
import { PrismaService } from 'src/shared/database/prisma.service';
import { AppLogger } from 'src/shared/observability/app-logger.service';
import { StorageService } from 'src/shared/storage/storage.service';
import { TenantContextService } from 'src/shared/tenant/tenant-context.service';
import { ReportsService } from './reports.service';

/**
 * Report listing, download and removal. Runs against the database configured in .env;
 * S3 and the queue are stubbed.
 */
describe('Reports (integration)', () => {
  const ctx = new TenantContextService();
  const prisma = new PrismaService(ctx);

  const storage = {
    getDownloadUrl: jest
      .fn()
      .mockImplementation((key: string) =>
        Promise.resolve(`https://s3.example/${key}?signed=1`),
      ),
    deleteObject: jest.fn().mockResolvedValue(undefined),
  } as unknown as StorageService;

  const queue = {
    enqueue: jest.fn().mockResolvedValue(undefined),
  } as unknown as ReportsQueue;

  const reports = new ReportsService(
    prisma,
    queue,
    storage,
    ctx,
    new AppLogger(ctx),
  );

  let tenantId: string;
  let otherTenantId: string;

  const run = <T>(cb: () => Promise<T>): Promise<T> =>
    ctx.run({ tenantId, role: Role.ADMIN }, async () => await cb());

  /** Puts a report straight into a terminal state, skipping the worker. */
  const makeReport = (data: Record<string, any> = {}, owner = tenantId) =>
    prisma.report.create({
      data: {
        tenantId: owner,
        type: 'REQUESTS_EXCEL',
        status: 'DONE',
        storageKey: `tenants/${owner}/reports/${randomUUID()}/relatorio.xlsx`,
        filename: 'relatorio.xlsx',
        ...data,
      },
    });

  beforeAll(async () => {
    await prisma.$connect();
    const [a, b] = await Promise.all([
      prisma.tenant.create({
        data: { slug: `rep-a-${randomUUID()}`, name: 'Prefeitura A' },
      }),
      prisma.tenant.create({
        data: { slug: `rep-b-${randomUUID()}`, name: 'Prefeitura B' },
      }),
    ]);
    tenantId = a.id;
    otherTenantId = b.id;
  });

  afterAll(async () => {
    await prisma.tenant.deleteMany({
      where: { id: { in: [tenantId, otherTenantId] } },
    });
    await prisma.$disconnect();
  });

  beforeEach(() => jest.clearAllMocks());

  describe('listing', () => {
    it('returns only the current tenant reports, without the storage key', async () => {
      await run(async () => {
        await makeReport();
        await makeReport({}, otherTenantId);

        const { data, totalCount } = await reports.findAll({});

        expect(totalCount).toBe(1);
        // The whole point: a report from another prefeitura is invisible here, so
        // the client has no reason to keep ids around locally.
        expect(data).toHaveLength(1);
        expect(data[0]).toMatchObject({ status: 'DONE', hasFile: true });
        expect(data[0]).not.toHaveProperty('storageKey');
        // Listing must not hand out signed links for files nobody asked for.
        expect(storage.getDownloadUrl).not.toHaveBeenCalled();
      });
    });

    it('filters by status and flags reports without a file', async () => {
      await run(async () => {
        await makeReport({
          status: 'FAILED',
          storageKey: null,
          filename: null,
          error: 'boom',
        });

        const failed = await reports.findAll({ status: 'FAILED' });

        expect(failed.data).toHaveLength(1);
        expect(failed.data[0]).toMatchObject({ hasFile: false, error: 'boom' });
      });
    });
  });

  describe('download', () => {
    it('signs a fresh URL at click time', async () => {
      await run(async () => {
        const report = await makeReport();

        const { downloadUrl, filename } = await reports.getDownloadUrl(
          report.id,
        );

        expect(downloadUrl).toContain('signed=1');
        expect(filename).toBe('relatorio.xlsx');
        expect(storage.getDownloadUrl).toHaveBeenCalledWith(
          report.storageKey,
          'relatorio.xlsx',
        );
      });
    });

    it('explains why there is nothing to download yet', async () => {
      await run(async () => {
        const pending = await makeReport({
          status: 'PENDING',
          storageKey: null,
          filename: null,
        });

        await expect(reports.getDownloadUrl(pending.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    it('404s for a report of another tenant', async () => {
      const foreign = await makeReport({}, otherTenantId);

      await run(async () => {
        await expect(reports.findOne(foreign.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
        await expect(reports.getDownloadUrl(foreign.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });
  });

  describe('removal', () => {
    it('deletes the row and the S3 object', async () => {
      await run(async () => {
        const report = await makeReport();

        await reports.remove(report.id);

        expect(storage.deleteObject).toHaveBeenCalledWith(report.storageKey);
        await expect(reports.findOne(report.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    it('refuses to delete while the worker is still generating it', async () => {
      await run(async () => {
        const processing = await makeReport({
          status: 'PROCESSING',
          storageKey: null,
          filename: null,
        });

        // Deleting now would let the worker upload the file after the row is gone,
        // orphaning the object in S3.
        await expect(reports.remove(processing.id)).rejects.toBeInstanceOf(
          ConflictException,
        );
        expect(storage.deleteObject).not.toHaveBeenCalled();
      });
    });

    it('still removes the row when the S3 delete fails', async () => {
      await run(async () => {
        const report = await makeReport();
        (storage.deleteObject as jest.Mock).mockRejectedValueOnce(
          new Error('S3 down'),
        );

        await expect(reports.remove(report.id)).resolves.toEqual({ ok: true });
        await expect(reports.findOne(report.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });
    });

    it('cannot delete a report from another tenant', async () => {
      const foreign = await makeReport({}, otherTenantId);

      await run(async () => {
        await expect(reports.remove(foreign.id)).rejects.toBeInstanceOf(
          NotFoundException,
        );
      });

      // Untouched.
      expect(
        await prisma.report.findUnique({ where: { id: foreign.id } }),
      ).not.toBeNull();
    });
  });
});
