import {
  LegacyStockMutationGuard,
  IdempotencyConflictError,
  StockMutationKeyStore,
  runLegacyIdempotent,
  legacyIdempotencyKey,
  mutationFingerprint,
} from '../LegacyStockMutationGuard';

/** In-memory stand-in for prisma.stockMutationKeyModel with the same unique-key behaviour. */
function memoryStore() {
  const rows = new Map<string, any>();
  const id = (w: any) => `${w.tenantId_mutationId.tenantId}|${w.tenantId_mutationId.mutationId}`;
  const store: StockMutationKeyStore & { rows: Map<string, any> } = {
    rows,
    async create({ data }: any) {
      const k = `${data.tenantId}|${data.mutationId}`;
      if (rows.has(k)) throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      rows.set(k, { ...data });
      return data;
    },
    async findUnique({ where }: any) {
      return rows.get(id(where)) ?? null;
    },
    async update({ where, data }: any) {
      const row = rows.get(id(where));
      if (!row) throw Object.assign(new Error('not found'), { code: 'P2025' });
      Object.assign(row, data);
      return row;
    },
    async updateMany({ where, data }: any) {
      const row = rows.get(`${where.tenantId}|${where.mutationId}`);
      const matches = row && row.fingerprint === where.fingerprint && row.status === where.status
        && row.createdAt.getTime() < where.createdAt.lt.getTime();
      if (!matches) return { count: 0 };
      Object.assign(row, data);
      return { count: 1 };
    },
    async delete({ where }: any) {
      if (!rows.delete(id(where))) throw Object.assign(new Error('not found'), { code: 'P2025' });
    },
  };
  return store;
}

describe('LegacyStockMutationGuard', () => {
  it('runs a mutation once and replays its response for the same key and request', async () => {
    const store = memoryStore();
    const guard = new LegacyStockMutationGuard(store);
    const mutate = jest.fn().mockResolvedValue({ status: 200, body: { quantity: 7 } });

    const first = await guard.run('t-1', 'k-1', 'fp', mutate);
    const second = await guard.run('t-1', 'k-1', 'fp', mutate);

    expect(first).toEqual({ status: 200, body: { quantity: 7 }, replayed: false });
    expect(second).toEqual({ status: 200, body: { quantity: 7 }, replayed: true });
    expect(mutate).toHaveBeenCalledTimes(1);
    expect(store.rows.get('t-1|k-1')).toMatchObject({ status: 'COMPLETED', responseStatus: 200 });
  });

  it('refuses a reused key with a different request (422)', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    await guard.run('t-1', 'k-1', 'fp-a', async () => ({ status: 200, body: {} }));
    await expect(guard.run('t-1', 'k-1', 'fp-b', async () => ({ status: 200, body: {} })))
      .rejects.toMatchObject({ status: 422 });
  });

  it('answers 409 while the first attempt is still running, and never runs the mutation twice', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    let finish!: () => void;
    const slow = jest.fn(() => new Promise<any>((resolve) => { finish = () => resolve({ status: 200, body: { ok: true } }); }));

    const first = guard.run('t-1', 'k-1', 'fp', slow);
    await new Promise((r) => setImmediate(r));
    await expect(guard.run('t-1', 'k-1', 'fp', slow)).rejects.toBeInstanceOf(IdempotencyConflictError);
    finish();
    await expect(first).resolves.toMatchObject({ replayed: false });
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it('releases the key after a failed response or a thrown error, so a fixed retry runs', async () => {
    const store = memoryStore();
    const guard = new LegacyStockMutationGuard(store);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => ({ status: 409, body: { error: 'short' } })))
      .resolves.toEqual({ status: 409, body: { error: 'short' }, replayed: false });
    expect(store.rows.size).toBe(0);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => { throw new Error('db down'); })).rejects.toThrow('db down');
    expect(store.rows.size).toBe(0);

    await expect(guard.run('t-1', 'k-1', 'fp', async () => ({ status: 200, body: 'ok' })))
      .resolves.toMatchObject({ status: 200, replayed: false });
  });

  describe('stale PENDING keys (holder crashed mid-mutation)', () => {
    const LEASE = 60_000;
    function clock(start = Date.parse('2026-12-15T12:00:00Z')) {
      let t = start;
      return { now: () => new Date(t), advance: (ms: number) => { t += ms; } };
    }
    /** Simulates a crash: the claim is written, then the process dies before completing or releasing. */
    async function crashHolding(store: ReturnType<typeof memoryStore>, c: ReturnType<typeof clock>, fp = 'fp') {
      await store.create({ data: { tenantId: 't-1', mutationId: 'k-1', fingerprint: fp, status: 'PENDING', createdAt: c.now() } });
    }

    it('keeps answering 409 while the lease is live', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c);
      c.advance(LEASE - 1);
      const mutate = jest.fn();
      await expect(new LegacyStockMutationGuard(store, { leaseMs: LEASE, now: c.now }).run('t-1', 'k-1', 'fp', mutate))
        .rejects.toMatchObject({ status: 409 });
      expect(mutate).not.toHaveBeenCalled();
    });

    it('lets a same-request retry take the key over once the lease has run out, then replays', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c);
      c.advance(LEASE + 1);
      const guard = new LegacyStockMutationGuard(store, { leaseMs: LEASE, now: c.now });
      const mutate = jest.fn().mockResolvedValue({ status: 201, body: { quantity: 3 } });
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

      await expect(guard.run('t-1', 'k-1', 'fp', mutate)).resolves.toEqual({ status: 201, body: { quantity: 3 }, replayed: false });
      await expect(guard.run('t-1', 'k-1', 'fp', mutate)).resolves.toMatchObject({ status: 201, replayed: true });
      expect(mutate).toHaveBeenCalledTimes(1);
      expect(store.rows.get('t-1|k-1')).toMatchObject({ status: 'COMPLETED', createdAt: c.now() });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('took over stale PENDING key'));
      warn.mockRestore();
    });

    it('still refuses a different request on a stale key (422)', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c, 'fp-a');
      c.advance(LEASE * 10);
      await expect(new LegacyStockMutationGuard(store, { leaseMs: LEASE, now: c.now }).run('t-1', 'k-1', 'fp-b', jest.fn()))
        .rejects.toMatchObject({ status: 422 });
    });

    it('lets only one of two racing retries take over', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c);
      c.advance(LEASE + 1);
      const guard = new LegacyStockMutationGuard(store, { leaseMs: LEASE, now: c.now });
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      let finish!: () => void;
      const mutate = jest.fn(() => new Promise<any>((resolve) => { finish = () => resolve({ status: 200, body: {} }); }));

      const first = guard.run('t-1', 'k-1', 'fp', mutate);
      await new Promise((r) => setImmediate(r));
      await expect(guard.run('t-1', 'k-1', 'fp', mutate)).rejects.toMatchObject({ status: 409 });
      finish();
      await expect(first).resolves.toMatchObject({ replayed: false });
      expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('releases a taken-over key when the retried mutation fails', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c);
      c.advance(LEASE + 1);
      jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      await expect(new LegacyStockMutationGuard(store, { leaseMs: LEASE, now: c.now })
        .run('t-1', 'k-1', 'fp', async () => ({ status: 409, body: { error: 'short' } })))
        .resolves.toMatchObject({ status: 409 });
      expect(store.rows.size).toBe(0);
    });

    it('reads the lease from LEGACY_IDEMPOTENCY_LEASE_SECONDS, defaulting to 5 minutes', async () => {
      const store = memoryStore(); const c = clock();
      await crashHolding(store, c);
      c.advance(5 * 60_000 - 1);
      const saved = process.env.LEGACY_IDEMPOTENCY_LEASE_SECONDS;
      try {
        delete process.env.LEGACY_IDEMPOTENCY_LEASE_SECONDS;
        await expect(new LegacyStockMutationGuard(store, { now: c.now }).run('t-1', 'k-1', 'fp', jest.fn()))
          .rejects.toMatchObject({ status: 409 });
        process.env.LEGACY_IDEMPOTENCY_LEASE_SECONDS = '10';
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        await expect(new LegacyStockMutationGuard(store, { now: c.now })
          .run('t-1', 'k-1', 'fp', async () => ({ status: 200, body: {} }))).resolves.toMatchObject({ replayed: false });
      } finally {
        if (saved === undefined) delete process.env.LEGACY_IDEMPOTENCY_LEASE_SECONDS;
        else process.env.LEGACY_IDEMPOTENCY_LEASE_SECONDS = saved;
      }
    });

    afterEach(() => jest.restoreAllMocks());
  });

  it('scopes keys per tenant', async () => {
    const guard = new LegacyStockMutationGuard(memoryStore());
    const mutate = jest.fn().mockResolvedValue({ status: 200, body: {} });
    await guard.run('t-1', 'k-1', 'fp', mutate);
    await guard.run('t-2', 'k-1', 'fp-other', mutate);
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('answers 409 when the holder released the key between insert and read', async () => {
    const store = memoryStore();
    store.create = async () => { throw Object.assign(new Error('dup'), { code: '23505' }); };
    const guard = new LegacyStockMutationGuard(store);
    await expect(guard.run('t-1', 'k', 'fp', jest.fn())).rejects.toMatchObject({ status: 409 });
  });

  it('rethrows store errors that are not unique violations', async () => {
    const store = memoryStore();
    store.create = async () => { throw new Error('connection lost'); };
    await expect(new LegacyStockMutationGuard(store).run('t', 'k', 'fp', jest.fn())).rejects.toThrow('connection lost');
  });
});

describe('legacyIdempotencyKey', () => {
  it('reads the header or body mutationId, and is optional', () => {
    expect(legacyIdempotencyKey({ 'idempotency-key': ' k-1 ' }, {})).toBe('k-1');
    expect(legacyIdempotencyKey({ 'idempotency-key': ['k-2'] }, undefined)).toBe('k-2');
    expect(legacyIdempotencyKey({}, { mutationId: 'k-3' })).toBe('k-3');
    expect(legacyIdempotencyKey({}, {})).toBeNull();
    expect(legacyIdempotencyKey(undefined, null)).toBeNull();
  });

  it('rejects a mismatch, a blank key, or an overlong key', () => {
    expect(() => legacyIdempotencyKey({ 'idempotency-key': 'a' }, { mutationId: 'b' })).toThrow(/differ/);
    expect(() => legacyIdempotencyKey({ 'idempotency-key': '  ' }, {})).toThrow();
    expect(() => legacyIdempotencyKey({}, { mutationId: 'x'.repeat(101) })).toThrow();
  });
});

describe('mutationFingerprint', () => {
  it('ignores key order and treats undefined as null', () => {
    expect(mutationFingerprint({ a: 1, b: undefined })).toBe(mutationFingerprint({ b: null, a: 1 }));
    expect(mutationFingerprint({ a: 1 })).not.toBe(mutationFingerprint({ a: 2 }));
  });
});

describe('runLegacyIdempotent', () => {
  it('runs without a key as before', async () => {
    const mutate = jest.fn().mockResolvedValue({ q: 1 });
    await runLegacyIdempotent(memoryStore(), 't', undefined, {}, mutate);
    await runLegacyIdempotent(memoryStore(), 't', null, {}, mutate);
    expect(mutate).toHaveBeenCalledTimes(2);
  });

  it('runs once per key and returns the stored value on replay', async () => {
    const store = memoryStore();
    const mutate = jest.fn().mockResolvedValue({ quantity: 3 });
    const first = await runLegacyIdempotent(store, 't', 'k', { sku: 'A' }, mutate);
    const second = await runLegacyIdempotent(store, 't', ' k ', { sku: 'A' }, mutate);
    expect(first).toEqual({ value: { quantity: 3 }, replayed: false });
    expect(second).toEqual({ value: { quantity: 3 }, replayed: true });
    expect(mutate).toHaveBeenCalledTimes(1);
    await expect(runLegacyIdempotent(store, 't', 'k', { sku: 'B' }, mutate)).rejects.toMatchObject({ status: 422 });
  });

  it('rejects a blank key', async () => {
    await expect(runLegacyIdempotent(memoryStore(), 't', '  ', {}, jest.fn())).rejects.toThrow();
  });
});
