import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { createCanonicalRouter } from '../../http/canonicalRouter';
import {
  InsufficientStockError,
  OptimisticConcurrencyError,
} from '../CanonicalCatalogStockRepository';
import {
  ExtendedEntityNotFoundError,
  InsufficientCostLayersError,
} from '../CanonicalExtendedFeaturesRepository';
import { JournalBalanceError } from '../CanonicalJournalsOutboxRepository';
import {
  CanonicalStorageRuntime,
  closeCanonicalRuntime,
  getCanonicalRuntime,
  loadCanonicalStorageConfig,
  setCanonicalRuntime,
} from '../CanonicalStorageRuntime';

function requestJson(
  server: http.Server,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: any
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as any;
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const reqHeaders: Record<string, string> = { ...headers };
    if (payload !== undefined) {
      reqHeaders['Content-Type'] = 'application/json';
      reqHeaders['Content-Length'] = String(Buffer.byteLength(payload));
    }
    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path, method, headers: reqHeaders },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
        });
      }
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

describe('CanonicalStorageRuntime and createCanonicalRouter (GraphQL)', () => {
  const originalEnv = { ...process.env };

  afterEach(async () => {
    process.env = { ...originalEnv };
    await closeCanonicalRuntime();
    setCanonicalRuntime(null);
  });

  test('loadCanonicalStorageConfig and runtime lifecycle validate fail-closed', async () => {
    delete process.env.STORAGE_MODE;
    delete process.env.CANONICAL_SCHEMA;
    delete process.env.CANONICAL_DATABASE_URL;
    delete process.env.DATABASE_URL;
    expect(loadCanonicalStorageConfig().storageMode).toBe('legacy');
    expect(getCanonicalRuntime()).toBeNull();

    process.env.DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    expect(loadCanonicalStorageConfig().storageMode).toBe('canonical');
    process.env.STORAGE_MODE = 'legacy';
    expect(loadCanonicalStorageConfig().storageMode).toBe('legacy');

    process.env.STORAGE_MODE = 'invalid';
    expect(() => loadCanonicalStorageConfig()).toThrow(/Unsupported STORAGE_MODE/);

    process.env.STORAGE_MODE = 'canonical';
    delete process.env.DATABASE_URL;
    expect(() => loadCanonicalStorageConfig()).toThrow(/CANONICAL_DATABASE_URL/);

    process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    process.env.CANONICAL_SCHEMA = 'public';
    expect(() => loadCanonicalStorageConfig()).toThrow(/Invalid CANONICAL_SCHEMA/);

    process.env.CANONICAL_SCHEMA = 'inventory';
    const cfg = loadCanonicalStorageConfig();
    expect(cfg.isCanonical).toBe(true);

    expect(() =>
      CanonicalStorageRuntime.fromConfig({
        storageMode: 'legacy',
        isCanonical: false,
        schema: 'inventory',
        databaseUrl: null,
      })
    ).toThrow(/requires STORAGE_MODE=canonical/);

    const closeFn = jest.fn(async () => {});
    const rt = new CanonicalStorageRuntime({ connect: jest.fn() } as any, 'inventory', closeFn);
    setCanonicalRuntime(rt);
    expect(getCanonicalRuntime()).toBe(rt);
    await closeCanonicalRuntime();
    expect(closeFn).toHaveBeenCalledTimes(1);
  });

  test('canonicalRouter enforces JWT, tenant match, STORAGE_MODE, and dispatches all endpoints', async () => {
    process.env.JWT_SECRET = 'test-canonical-secret';
    const app = express();
    app.use('/api/v1/canonical', createCanonicalRouter());
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // Missing / bad / missing-tenant tokens -> 401
      expect((await requestJson(server, 'GET', '/api/v1/canonical/status')).status).toBe(401);
      expect(
        (await requestJson(server, 'GET', '/api/v1/canonical/status', { Authorization: 'Bearer bad.tok.en' })).status
      ).toBe(401);
      const noTenantTok = jwt.sign({ actorId: 'u-1' }, 'test-canonical-secret', { algorithm: 'HS256' });
      expect(
        (await requestJson(server, 'GET', '/api/v1/canonical/status', { Authorization: `Bearer ${noTenantTok}` })).status
      ).toBe(401);

      const token = jwt.sign({ tenantId: 'tenant-alpha', actorId: 'u-1', role: 'ADMIN' }, 'test-canonical-secret', {
        algorithm: 'HS256',
      });
      const authHeaders = { Authorization: `Bearer ${token}` };

      // Mismatch -> 403
      expect(
        (await requestJson(server, 'GET', '/api/v1/canonical/status', { ...authHeaders, 'X-Tenant-Id': 'tenant-beta' })).status
      ).toBe(403);

      // Legacy mode -> 503
      process.env.STORAGE_MODE = 'legacy';
      expect((await requestJson(server, 'GET', '/api/v1/canonical/status', authHeaders)).status).toBe(503);

      // Canonical mode with mocked runtime covering all 13 routes + error paths
      process.env.STORAGE_MODE = 'canonical';
      process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
      process.env.CANONICAL_SCHEMA = 'inventory';

      const mockRuntime: any = {
        schema: 'inventory',
        close: jest.fn(async () => {}),
        identity: {
          upsertTenant: jest.fn(async (id: string, name: string) => ({ id, name })),
          upsertPermission: jest.fn(async (t: string, id: string) => ({ tenantId: t, id })),
          upsertRole: jest.fn(async (t: string, id: string, name: string) => ({ tenantId: t, id, name })),
          grantPermissionToRole: jest.fn(async () => {}),
          createUser: jest.fn(async (t: string, input: any) => ({ tenantId: t, id: input.id, email: input.email, role: 'NONE' })),
          assignRoleToUser: jest.fn(async () => 'role-editor'),
          hasPermission: jest.fn(async () => true),
        },
        catalogStock: {
          ensureTenantAndLocation: jest.fn(async () => {}),
          upsertProductAndVariant: jest.fn(async (p: any) => ({ id: p.variantId, sku: p.sku })),
          assignBarcode: jest.fn(async () => {}),
          getStockBySku: jest.fn(async (_t: string, sku: string) => (sku === 'MISSING' ? null : { sku, quantity: '5' })),
          receiveStock: jest.fn(async (p: any) => {
            if (p.mutationId === 'conflict') throw new OptimisticConcurrencyError('version mismatch');
            return { variantId: p.variantId, quantity: String(p.quantity), version: 1 };
          }),
          dispatchStock: jest.fn(async (p: any) => {
            if (p.mutationId === 'short') throw new InsufficientStockError('insufficient stock');
            return { variantId: p.variantId, quantity: '2', version: 2 };
          }),
        },
        journalsOutbox: {
          postJournal: jest.fn(async (p: any) => {
            if (p.journalId === 'unbalanced') throw new JournalBalanceError('unbalanced');
            return { id: p.journalId, number: 1, status: 'POSTED' };
          }),
          getJournal: jest.fn(async (_t: string, id: string) => (id === 'missing' ? null : { id, status: 'POSTED' })),
          appendOutboxEvent: jest.fn(async (p: any) => ({ id: p.eventId || 'ev-1', sequence: 1 })),
        },
        extendedFeatures: {
          createAccountingPeriod: jest.fn(async (p: any) => ({ id: p.id, status: 'OPEN' })),
          closeAccountingPeriod: jest.fn(async (_t: string, id: string) => (id === 'missing' ? null : { id, status: 'CLOSED' })),
          getAccountingPeriod: jest.fn(async (_t: string, id: string) => (id === 'missing' ? null : { id, status: 'OPEN' })),
          addCostLayer: jest.fn(async (p: any) => ({ id: p.id, unitCostCents: p.unitCostCents })),
          consumeCostLayers: jest.fn(async (p: any) => {
            if (p.quantity === 999) throw new InsufficientCostLayersError('short');
            return { consumedQuantity: String(p.quantity), totalCostCents: 200, allocations: [] };
          }),
          upsertLot: jest.fn(async (p: any) => ({ id: p.id, lotNumber: p.lotNumber })),
          registerSerial: jest.fn(async (p: any) => ({ id: p.id, serialNumber: p.serialNumber })),
          getSerialByNumber: jest.fn(async (_t: string, sn: string) => (sn === 'MISSING' ? null : { serialNumber: sn })),
          setKitComponent: jest.fn(async (_t: string, k: string, c: string, q: any) => ({ kitVariantId: k, componentVariantId: c, quantity: String(q) })),
          listKitComponents: jest.fn(async () => [{ kitVariantId: 'kit-1', componentVariantId: 'v-1', quantity: '2' }]),
          upsertSupplier: jest.fn(async (p: any) => ({ id: p.id, code: p.code })),
          createPurchaseOrder: jest.fn(async (p: any) => ({ id: p.id, status: 'SUBMITTED' })),
          receivePurchaseOrderLine: jest.fn(async (_t: string, id: string) => {
            if (id === 'missing') throw new ExtendedEntityNotFoundError('missing');
            return { id, status: 'RECEIVED' };
          }),
          getPurchaseOrder: jest.fn(async (_t: string, id: string) => (id === 'missing' ? null : { id, status: 'RECEIVED' })),
          createTransfer: jest.fn(async (p: any) => ({ id: p.id, status: 'IN_TRANSIT' })),
          receiveTransferLine: jest.fn(async (_t: string, id: string) => {
            if (id === 'missing') throw new ExtendedEntityNotFoundError('missing');
            return { id, status: 'RECEIVED' };
          }),
          getTransfer: jest.fn(async (_t: string, id: string) => (id === 'missing' ? null : { id, status: 'RECEIVED' })),
        },
      };
      setCanonicalRuntime(mockRuntime);

      expect((await requestJson(server, 'GET', '/api/v1/canonical/status', authHeaders)).status).toBe(200);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/tenants', authHeaders, {
          name: 'Alpha',
          locationId: 'loc-1',
          locationName: 'Main',
        })).status
      ).toBe(200);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/catalog/variants', authHeaders, {
          productId: 'p-1',
          productName: 'Widget',
          variantId: 'v-1',
          sku: 'SKU-1',
          priceCents: 500,
          primaryBarcode: 'BC-1',
        })).status
      ).toBe(200);

      expect((await requestJson(server, 'GET', '/api/v1/canonical/stock/sku/SKU-1/loc-1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/stock/sku/MISSING/loc-1', authHeaders)).status).toBe(404);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/stock/receive', authHeaders, {
          variantId: 'v-1',
          locationId: 'loc-1',
          quantity: 5,
          mutationId: 'm-1',
          expectedVersion: 0,
        })).status
      ).toBe(200);
      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/stock/receive', authHeaders, {
          variantId: 'v-1',
          locationId: 'loc-1',
          quantity: 5,
          mutationId: 'conflict',
        })).status
      ).toBe(409);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/stock/dispatch', authHeaders, {
          variantId: 'v-1',
          locationId: 'loc-1',
          quantity: 3,
          mutationId: 'm-2',
        })).status
      ).toBe(200);
      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/stock/dispatch', authHeaders, {
          variantId: 'v-1',
          locationId: 'loc-1',
          quantity: 99,
          mutationId: 'short',
        })).status
      ).toBe(409);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/journals', authHeaders, {
          journalId: 'j-1',
          entryDate: '2026-12-03',
          description: 'Sale',
          lines: [],
        })).status
      ).toBe(200);
      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/journals', authHeaders, {
          journalId: 'unbalanced',
          entryDate: '2026-12-03',
          description: 'Bad',
          lines: [],
        })).status
      ).toBe(400);

      expect((await requestJson(server, 'GET', '/api/v1/canonical/journals/j-1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/journals/missing', authHeaders)).status).toBe(404);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/outbox', authHeaders, {
          streamId: 'orders',
          aggregateType: 'Order',
          aggregateId: 'o-1',
          eventType: 'Created',
          payload: { ok: true },
        })).status
      ).toBe(200);

      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/identity/permissions', authHeaders, { id: 'inventory:write' })).status
      ).toBe(200);
      expect(
        (await requestJson(server, 'POST', '/api/v1/canonical/identity/roles', authHeaders, {
          id: 'role-editor',
          name: 'Editor',
          permissions: ['inventory:write'],
        })).status
      ).toBe(200);
      const uRes = await requestJson(server, 'POST', '/api/v1/canonical/identity/users', authHeaders, {
        id: 'u-1',
        email: 'alice@example.com',
        passwordHash: 'hash',
        roleIds: ['role-editor'],
      });
      expect(uRes.status).toBe(200);
      expect(uRes.body.role).toBe('role-editor');

      const pRes = await requestJson(
        server,
        'GET',
        '/api/v1/canonical/identity/users/u-1/permissions/inventory:write',
        authHeaders
      );
      expect(pRes.status).toBe(200);
      expect(pRes.body.allowed).toBe(true);

      // 0004 Extended Feature Routes
      expect((await requestJson(server, 'POST', '/api/v1/canonical/periods', authHeaders, { id: 'p1', name: 'Q4', startDate: '2026-10-01', endDate: '2026-12-31' })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/periods/p1/close', authHeaders, { closedBy: 'u1' })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/periods/missing/close', authHeaders, { closedBy: 'u1' })).status).toBe(404);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/periods/p1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/periods/missing', authHeaders)).status).toBe(404);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/cost-layers', authHeaders, { id: 'cl1', variantId: 'v1', locationId: 'loc1', quantity: 5, unitCostCents: 100 })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/cost-layers/consume', authHeaders, { variantId: 'v1', locationId: 'loc1', quantity: 2 })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/cost-layers/consume', authHeaders, { variantId: 'v1', locationId: 'loc1', quantity: 999 })).status).toBe(409);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/lots', authHeaders, { id: 'lot1', variantId: 'v1', locationId: 'loc1', lotNumber: 'L1', quantity: 5 })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/serials', authHeaders, { id: 'sn1', variantId: 'v1', serialNumber: 'SN1' })).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/serials/SN1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/serials/MISSING', authHeaders)).status).toBe(404);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/kits/components', authHeaders, { kitVariantId: 'kit1', componentVariantId: 'v1', quantity: 2 })).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/kits/kit1/components', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/suppliers', authHeaders, { id: 'sup1', code: 'S1', name: 'Acme' })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/purchase-orders', authHeaders, { id: 'po1', supplierId: 'sup1', locationId: 'loc1', poNumber: 'PO1', lines: [] })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/purchase-orders/po1/receive', authHeaders, { variantId: 'v1', quantity: 5 })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/purchase-orders/missing/receive', authHeaders, { variantId: 'v1', quantity: 5 })).status).toBe(404);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/purchase-orders/po1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/purchase-orders/missing', authHeaders)).status).toBe(404);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/transfers', authHeaders, { id: 'tr1', fromLocationId: 'loc1', toLocationId: 'loc2', lines: [] })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/transfers/tr1/receive', authHeaders, { variantId: 'v1', quantity: 5 })).status).toBe(200);
      expect((await requestJson(server, 'POST', '/api/v1/canonical/transfers/missing/receive', authHeaders, { variantId: 'v1', quantity: 5 })).status).toBe(404);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/transfers/tr1', authHeaders)).status).toBe(200);
      expect((await requestJson(server, 'GET', '/api/v1/canonical/transfers/missing', authHeaders)).status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
