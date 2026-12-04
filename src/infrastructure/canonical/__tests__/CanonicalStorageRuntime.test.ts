import express from 'express';
import http from 'http';
import jwt from 'jsonwebtoken';
import { createCanonicalRouter } from '../../http/canonicalRouter';
import {
  loadCanonicalStorageConfig,
  setCanonicalRuntime,
} from '../CanonicalStorageRuntime';

function requestJson(
  server: http.Server,
  method: string,
  path: string,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const addr = server.address() as any;
    const req = http.request(
      { hostname: '127.0.0.1', port: addr.port, path, method, headers },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => {
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

describe('CanonicalStorageRuntime and createCanonicalRouter (GraphQL)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    setCanonicalRuntime(null);
  });

  test('loadCanonicalStorageConfig defaults to legacy and validates fail-closed', () => {
    delete process.env.STORAGE_MODE;
    delete process.env.CANONICAL_SCHEMA;
    delete process.env.CANONICAL_DATABASE_URL;
    expect(loadCanonicalStorageConfig().storageMode).toBe('legacy');

    process.env.STORAGE_MODE = 'invalid';
    expect(() => loadCanonicalStorageConfig()).toThrow(/Unsupported STORAGE_MODE/);

    process.env.STORAGE_MODE = 'canonical';
    delete process.env.DATABASE_URL;
    expect(() => loadCanonicalStorageConfig()).toThrow(/CANONICAL_DATABASE_URL/);

    process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
    process.env.CANONICAL_SCHEMA = 'inventory';
    expect(loadCanonicalStorageConfig().isCanonical).toBe(true);
  });

  test('canonicalRouter enforces JWT, tenant match, and STORAGE_MODE=canonical', async () => {
    process.env.JWT_SECRET = 'test-canonical-secret';
    const app = express();
    app.use('/api/v1/canonical', createCanonicalRouter());
    const server = await new Promise<http.Server>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });

    try {
      // Missing token -> 401
      const r401 = await requestJson(server, 'GET', '/api/v1/canonical/status');
      expect(r401.status).toBe(401);

      const token = jwt.sign({ tenantId: 'tenant-alpha', actorId: 'u-1', role: 'ADMIN' }, 'test-canonical-secret', {
        algorithm: 'HS256',
      });

      // Mismatch -> 403
      const r403 = await requestJson(server, 'GET', '/api/v1/canonical/status', {
        Authorization: `Bearer ${token}`,
        'X-Tenant-Id': 'tenant-beta',
      });
      expect(r403.status).toBe(403);

      // Legacy mode -> 503
      delete process.env.STORAGE_MODE;
      const r503 = await requestJson(server, 'GET', '/api/v1/canonical/status', {
        Authorization: `Bearer ${token}`,
      });
      expect(r503.status).toBe(503);

      // Canonical mode -> 200
      process.env.STORAGE_MODE = 'canonical';
      process.env.CANONICAL_DATABASE_URL = 'postgresql://u:p@localhost:5432/db';
      process.env.CANONICAL_SCHEMA = 'inventory';
      setCanonicalRuntime({
        schema: 'inventory',
        identity: { hasPermission: jest.fn(async () => true) },
        catalogStock: {},
        journalsOutbox: {},
      } as any);

      const r200 = await requestJson(server, 'GET', '/api/v1/canonical/status', {
        Authorization: `Bearer ${token}`,
      });
      expect(r200.status).toBe(200);
      expect(r200.body).toEqual({ storageMode: 'canonical', canonicalSchema: 'inventory' });

      const rPerm = await requestJson(
        server,
        'GET',
        '/api/v1/canonical/identity/users/u-1/permissions/inventory:write',
        { Authorization: `Bearer ${token}` }
      );
      expect(rPerm.status).toBe(200);
      expect(rPerm.body.allowed).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
