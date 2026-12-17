import { InMemoryLedgerRepository } from '../InMemoryLedgerRepository';
import { LedgerEntry } from '../../../domain/entities/LedgerEntry';
import { LedgerEntryId } from '../../../domain/valueObjects/LedgerEntryId';
import { TenantId } from '../../../domain/valueObjects/TenantId';
import { LocationId } from '../../../domain/valueObjects/LocationId';
import { ProductVariantId } from '../../../domain/valueObjects/ProductVariantId';
import { ReasonCode } from '../../../domain/enums/ReasonCode';
import { ActorId } from '../../../domain/valueObjects/ActorId';

describe('InMemoryLedgerRepository', () => {
  const makeEntry = (overrides: {
    id?: string;
    tenantId?: string;
    locationId?: string;
    variantId?: string;
    quantity?: number;
    occurredAt?: Date;
    lotNumber?: string;
  } = {}) =>
    new LedgerEntry(
      new LedgerEntryId(overrides.id ?? 'le-1'),
      new TenantId(overrides.tenantId ?? 'tenant-1'),
      new LocationId(overrides.locationId ?? 'loc-1'),
      new ProductVariantId(overrides.variantId ?? 'var-1'),
      overrides.quantity ?? 10,
      ReasonCode.Restock,
      new ActorId('actor-1'),
      overrides.occurredAt ?? new Date('2026-01-10T00:00:00Z'),
      'ref-1',
      overrides.lotNumber ? { lotNumber: overrides.lotNumber } : undefined
    );

  it('appends single and batched entries and computes quantities', async () => {
    const repo = new InMemoryLedgerRepository();
    const v1 = new ProductVariantId('var-1');
    const v2 = new ProductVariantId('var-2');
    const l1 = new LocationId('loc-1');
    const l2 = new LocationId('loc-2');

    await repo.append(makeEntry({ id: 'e1', variantId: 'var-1', locationId: 'loc-1', quantity: 10, occurredAt: new Date('2026-01-01T00:00:00Z') }));
    await repo.appendBatch([
      makeEntry({ id: 'e2', variantId: 'var-1', locationId: 'loc-1', quantity: -3, occurredAt: new Date('2026-01-05T00:00:00Z') }),
      makeEntry({ id: 'e3', variantId: 'var-2', locationId: 'loc-1', quantity: 5, occurredAt: new Date('2026-01-06T00:00:00Z') }),
      makeEntry({ id: 'e4', variantId: 'var-1', locationId: 'loc-2', quantity: 20, occurredAt: new Date('2026-01-07T00:00:00Z') }),
    ]);

    expect(await repo.currentQuantity(v1, l1)).toBe(7);
    expect(await repo.currentQuantityAt(v1, l1, new Date('2026-01-02T00:00:00Z'))).toBe(10);
    expect(await repo.currentQuantityAt(v1, l1, new Date('2026-01-05T00:00:00Z'))).toBe(7);

    const qtyMap = await repo.currentQuantities([v1, v2], l1);
    expect(qtyMap.get('var-1')).toBe(7);
    expect(qtyMap.get('var-2')).toBe(5);
  });

  it('queries entriesFor, entriesForBatch, findRecallEntries, hasAnyEntries, hasAnyEntriesBatch', async () => {
    const repo = new InMemoryLedgerRepository();
    const v1 = new ProductVariantId('var-1');
    const v2 = new ProductVariantId('var-2');
    const v3 = new ProductVariantId('var-3');
    const l1 = new LocationId('loc-1');

    await repo.appendBatch([
      makeEntry({ id: 'e1', variantId: 'var-1', locationId: 'loc-1', lotNumber: 'LOT-A' }),
      makeEntry({ id: 'e2', variantId: 'var-1', locationId: 'loc-2', lotNumber: 'LOT-B' }),
      makeEntry({ id: 'e3', variantId: 'var-2', locationId: 'loc-1', lotNumber: 'LOT-A' }),
    ]);

    expect(await repo.entriesFor(v1)).toHaveLength(2);
    expect(await repo.entriesFor(v1, l1)).toHaveLength(1);

    const batchAll = await repo.entriesForBatch([v1, v2]);
    expect(batchAll.get('var-1')).toHaveLength(2);
    expect(batchAll.get('var-2')).toHaveLength(1);

    const batchLoc = await repo.entriesForBatch([v1, v2], l1);
    expect(batchLoc.get('var-1')).toHaveLength(1);

    const recalls = await repo.findRecallEntries('LOT-A');
    expect(recalls).toHaveLength(2);

    expect(await repo.hasAnyEntries(v1, l1)).toBe(true);
    expect(await repo.hasAnyEntries(v3, l1)).toBe(false);

    const hasBatch = await repo.hasAnyEntriesBatch([v1, v3], l1);
    expect(hasBatch.get('var-1')).toBe(true);
    expect(hasBatch.get('var-3')).toBe(false);
  });

  it('filters and sorts findRecentEntries by tenant, startDate, endDate, and limit', async () => {
    const repo = new InMemoryLedgerRepository();
    await repo.appendBatch([
      makeEntry({ id: 'e1', tenantId: 't1', occurredAt: new Date('2026-01-01T00:00:00Z') }),
      makeEntry({ id: 'e2', tenantId: 't1', occurredAt: new Date('2026-01-10T00:00:00Z') }),
      makeEntry({ id: 'e3', tenantId: 't1', occurredAt: new Date('2026-01-20T00:00:00Z') }),
      makeEntry({ id: 'e4', tenantId: 't2', occurredAt: new Date('2026-01-15T00:00:00Z') }),
    ]);

    const allT1 = await repo.findRecentEntries('t1');
    expect(allT1.map((e) => e.id.value)).toEqual(['e3', 'e2', 'e1']);

    const windowed = await repo.findRecentEntries('t1', '2026-01-05T00:00:00Z', '2026-01-15T00:00:00Z');
    expect(windowed.map((e) => e.id.value)).toEqual(['e2']);

    const limited = await repo.findRecentEntries('t1', undefined, undefined, 2);
    expect(limited.map((e) => e.id.value)).toEqual(['e3', 'e2']);
  });
});
