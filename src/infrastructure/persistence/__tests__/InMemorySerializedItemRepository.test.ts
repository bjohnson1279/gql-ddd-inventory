import { InMemorySerializedItemRepository } from "../InMemorySerializedItemRepository";
import { SerializedItem } from "../../../domain/entities/SerializedItem";
import { SerializedItemId } from "../../../domain/valueObjects/SerializedItemId";
import { SerialNumber } from "../../../domain/valueObjects/SerialNumber";
import { TenantId } from "../../../domain/valueObjects/TenantId";
import { LocationId } from "../../../domain/valueObjects/LocationId";
import { ProductVariantId } from "../../../domain/valueObjects/ProductVariantId";
import { SerializedItemStatus } from "../../../domain/enums/SerializedItemStatus";

describe("InMemorySerializedItemRepository", () => {
  it("supports save, update, saveBatch, lookups, and status counts", async () => {
    const repo = new InMemorySerializedItemRepository();
    const tenant = new TenantId("t1");
    const variant = new ProductVariantId("v1");
    const sn1 = new SerialNumber("SN-001");
    const sn2 = new SerialNumber("SN-002");

    const item1 = new SerializedItem(
      new SerializedItemId("id-1"),
      variant,
      sn1,
      tenant,
      new LocationId("LOC-1"),
      SerializedItemStatus.Pending
    );
    const item2 = new SerializedItem(
      new SerializedItemId("id-2"),
      variant,
      sn2,
      tenant,
      new LocationId("LOC-1"),
      SerializedItemStatus.Pending
    );

    await repo.save(item1);
    await repo.save(item1);
    await repo.saveBatch([item2]);

    expect(await repo.isRegistered(sn1, tenant)).toBe(true);
    expect(await repo.isRegistered(new SerialNumber("SN-999"), tenant)).toBe(false);
    expect((await repo.findBySerial(sn1, tenant))?.id.equals(item1.id)).toBe(true);
    expect(await repo.findBySerial(new SerialNumber("SN-999"), tenant)).toBeNull();

    expect((await repo.findBySerialAndVariant(sn1, variant))?.id.equals(item1.id)).toBe(true);
    expect(await repo.findBySerialAndVariant(new SerialNumber("SN-999"), variant)).toBeNull();

    expect(await repo.findBySerialsAndVariantsBatch([{ serialNumber: sn1, variantId: variant }])).toHaveLength(1);
    expect(await repo.findManyBySerialsAndVariant([sn1, sn2], variant)).toHaveLength(2);
    expect(await repo.findByVariantId(variant, tenant)).toHaveLength(2);

    expect(await repo.countByStatus(variant, SerializedItemStatus.Pending)).toBe(2);
    const counts = await repo.countAllStatuses(variant);
    expect(counts[SerializedItemStatus.Pending]).toBe(2);
  });
});
