import crypto from 'crypto';
import { CanonicalPool, CanonicalQueryClient } from './CanonicalCatalogStockRepository';

const SCHEMA_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const RESERVED_SCHEMAS = new Set(['public', 'pg_catalog', 'information_schema']);

export class InsufficientCostLayersError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InsufficientCostLayersError';
  }
}

export class ExtendedEntityNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ExtendedEntityNotFoundError';
  }
}

export interface CanonicalAccountingPeriodRecord {
  tenantId: string;
  id: string;
  name: string;
  startDate: string;
  endDate: string;
  status: string;
  closedAt: string | null;
  closedBy: string | null;
}

export interface CanonicalCostLayerRecord {
  tenantId: string;
  id: string;
  variantId: string;
  locationId: string;
  method: string;
  initialQuantity: string;
  remainingQuantity: string;
  unitCostCents: number;
  currency: string;
  version: number;
}

export interface CanonicalCostConsumptionResult {
  consumedQuantity: string;
  totalCostCents: number;
  allocations: Array<{ layerId: string; quantity: string; unitCostCents: number }>;
}

export interface CanonicalLotRecord {
  tenantId: string;
  id: string;
  variantId: string;
  locationId: string;
  lotNumber: string;
  quantity: string;
  status: string;
}

export interface CanonicalSerialRecord {
  tenantId: string;
  id: string;
  variantId: string;
  locationId: string | null;
  lotId: string | null;
  serialNumber: string;
  status: string;
  unitCostCents: number | null;
  currency: string | null;
}

export interface CanonicalKitComponentRecord {
  tenantId: string;
  kitVariantId: string;
  componentVariantId: string;
  quantity: string;
}

export interface CanonicalSupplierRecord {
  tenantId: string;
  id: string;
  code: string;
  name: string;
  email: string | null;
  currency: string;
  active: boolean;
}

export interface CanonicalPurchaseOrderLineRecord {
  id: string;
  variantId: string;
  orderedQuantity: string;
  receivedQuantity: string;
  unitCostCents: number;
}

export interface CanonicalPurchaseOrderRecord {
  tenantId: string;
  id: string;
  supplierId: string;
  locationId: string;
  poNumber: string;
  status: string;
  currency: string;
  lines: CanonicalPurchaseOrderLineRecord[];
}

export interface CanonicalTransferLineRecord {
  id: string;
  variantId: string;
  quantity: string;
  receivedQuantity: string;
}

export interface CanonicalTransferRecord {
  tenantId: string;
  id: string;
  fromLocationId: string;
  toLocationId: string;
  status: string;
  lines: CanonicalTransferLineRecord[];
}

/**
 * Explicit `inventory.*` repository for migration 0004 (Extended Feature Stores):
 * accounting_periods, cost_layers, lots, serial_numbers, kit_components,
 * suppliers, purchase_orders, purchase_order_lines, transfers, and transfer_lines.
 */
export class CanonicalExtendedFeaturesRepository {
  public readonly schema: string;

  constructor(private readonly pool: CanonicalPool, schema: string = 'inventory') {
    if (!SCHEMA_RE.test(schema) || RESERVED_SCHEMAS.has(schema)) {
      throw new Error(`Invalid canonical schema name: ${schema}`);
    }
    this.schema = schema;
  }

  private tbl(name: string): string {
    return `"${this.schema}"."${name}"`;
  }

  private async withTenantTx<T>(
    tenantId: string,
    fn: (client: CanonicalQueryClient) => Promise<T>
  ): Promise<T> {
    if (!tenantId || !tenantId.trim()) {
      throw new Error('tenantId is required for canonical RLS context');
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('inventory.tenant_id', $1, true)", [tenantId]);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback error
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // ------------------------------------------------------------------
  // Accounting Periods
  // ------------------------------------------------------------------

  async createAccountingPeriod(params: {
    tenantId: string;
    id: string;
    name: string;
    startDate: string;
    endDate: string;
  }): Promise<CanonicalAccountingPeriodRecord> {
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('accounting_periods')}
           (tenant_id, id, name, start_date, end_date, status)
         VALUES ($1, $2, $3, $4::date, $5::date, 'OPEN')
         RETURNING tenant_id, id, name, start_date::text AS start_date, end_date::text AS end_date,
                   status, closed_at, closed_by`,
        [params.tenantId, params.id, params.name, params.startDate, params.endDate]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        name: String(r.name),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        status: String(r.status),
        closedAt: r.closed_at != null ? String(r.closed_at) : null,
        closedBy: r.closed_by != null ? String(r.closed_by) : null,
      };
    });
  }

  async closeAccountingPeriod(
    tenantId: string,
    periodId: string,
    closedBy: string
  ): Promise<CanonicalAccountingPeriodRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `UPDATE ${this.tbl('accounting_periods')}
         SET status = 'CLOSED', closed_at = now(), closed_by = $3
         WHERE tenant_id = $1 AND id = $2
         RETURNING tenant_id, id, name, start_date::text AS start_date, end_date::text AS end_date,
                   status, closed_at, closed_by`,
        [tenantId, periodId, closedBy]
      );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        name: String(r.name),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        status: String(r.status),
        closedAt: r.closed_at != null ? String(r.closed_at) : null,
        closedBy: r.closed_by != null ? String(r.closed_by) : null,
      };
    });
  }

  async getAccountingPeriod(
    tenantId: string,
    periodId: string
  ): Promise<CanonicalAccountingPeriodRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT tenant_id, id, name, start_date::text AS start_date, end_date::text AS end_date,
                status, closed_at, closed_by
         FROM ${this.tbl('accounting_periods')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, periodId]
      );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        name: String(r.name),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        status: String(r.status),
        closedAt: r.closed_at != null ? String(r.closed_at) : null,
        closedBy: r.closed_by != null ? String(r.closed_by) : null,
      };
    });
  }

  // ------------------------------------------------------------------
  // Cost Layers (FIFO / LIFO)
  // ------------------------------------------------------------------

  async addCostLayer(params: {
    tenantId: string;
    id: string;
    variantId: string;
    locationId: string;
    quantity: number | string;
    unitCostCents: number;
    currency?: string;
    method?: string;
    sourceMovementId?: string | null;
  }): Promise<CanonicalCostLayerRecord> {
    const qtyNum = Number(params.quantity);
    if (!Number.isFinite(qtyNum) || qtyNum <= 0) {
      throw new Error('cost layer quantity must be > 0');
    }
    const qtyStr = String(params.quantity);
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('cost_layers')}
           (tenant_id, id, variant_id, location_id, method, initial_quantity,
            remaining_quantity, unit_cost_cents, currency, source_movement_id)
         VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8, $9)
         RETURNING tenant_id, id, variant_id, location_id, method,
                   initial_quantity::text, remaining_quantity::text, unit_cost_cents, currency, version`,
        [
          params.tenantId,
          params.id,
          params.variantId,
          params.locationId,
          (params.method || 'FIFO').toUpperCase(),
          qtyStr,
          Math.trunc(params.unitCostCents),
          (params.currency || 'USD').toUpperCase(),
          params.sourceMovementId ?? null,
        ]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        variantId: String(r.variant_id),
        locationId: String(r.location_id),
        method: String(r.method),
        initialQuantity: String(r.initial_quantity),
        remainingQuantity: String(r.remaining_quantity),
        unitCostCents: Number(r.unit_cost_cents),
        currency: String(r.currency),
        version: Number(r.version),
      };
    });
  }

  async consumeCostLayers(params: {
    tenantId: string;
    variantId: string;
    locationId: string;
    quantity: number | string;
    method?: string;
  }): Promise<CanonicalCostConsumptionResult> {
    const need = Number(params.quantity);
    if (!Number.isFinite(need) || need <= 0) {
      throw new Error('consume quantity must be > 0');
    }
    const orderDir = (params.method || 'FIFO').toUpperCase() === 'LIFO' ? 'DESC' : 'ASC';
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `SELECT id, remaining_quantity, unit_cost_cents
         FROM ${this.tbl('cost_layers')}
         WHERE tenant_id = $1 AND variant_id = $2 AND location_id = $3 AND remaining_quantity > 0
         ORDER BY received_at ${orderDir}, id ${orderDir}
         FOR UPDATE`,
        [params.tenantId, params.variantId, params.locationId]
      );
      let rem = need;
      let totalCostCents = 0;
      const allocations: Array<{ layerId: string; quantity: string; unitCostCents: number }> = [];
      for (const r of res.rows) {
        if (rem <= 0) break;
        const avail = Number(r.remaining_quantity);
        const take = Math.min(avail, rem);
        const newRem = avail - take;
        await client.query(
          `UPDATE ${this.tbl('cost_layers')}
           SET remaining_quantity = $1, version = version + 1
           WHERE tenant_id = $2 AND id = $3`,
          [String(newRem), params.tenantId, String(r.id)]
        );
        const unitCents = Number(r.unit_cost_cents);
        totalCostCents += Math.round(take * unitCents);
        allocations.push({ layerId: String(r.id), quantity: String(take), unitCostCents: unitCents });
        rem -= take;
      }
      if (rem > 0) {
        throw new InsufficientCostLayersError(
          `Insufficient open cost layers for variant ${params.variantId} at ${params.locationId}`
        );
      }
      return { consumedQuantity: String(need), totalCostCents, allocations };
    });
  }

  // ------------------------------------------------------------------
  // Lots & Serial Numbers
  // ------------------------------------------------------------------

  async upsertLot(params: {
    tenantId: string;
    id: string;
    variantId: string;
    locationId: string;
    lotNumber: string;
    quantity: number | string;
    status?: string;
    manufacturedAt?: string | null;
    expiresAt?: string | null;
  }): Promise<CanonicalLotRecord> {
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('lots')}
           (tenant_id, id, variant_id, location_id, lot_number, quantity, status, manufactured_at, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           quantity = EXCLUDED.quantity, status = EXCLUDED.status
         RETURNING tenant_id, id, variant_id, location_id, lot_number, quantity::text, status`,
        [
          params.tenantId,
          params.id,
          params.variantId,
          params.locationId,
          params.lotNumber,
          String(params.quantity),
          (params.status || 'ACTIVE').toUpperCase(),
          params.manufacturedAt ?? null,
          params.expiresAt ?? null,
        ]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        variantId: String(r.variant_id),
        locationId: String(r.location_id),
        lotNumber: String(r.lot_number),
        quantity: String(r.quantity),
        status: String(r.status),
      };
    });
  }

  async registerSerial(params: {
    tenantId: string;
    id: string;
    variantId: string;
    serialNumber: string;
    locationId?: string | null;
    lotId?: string | null;
    status?: string;
    unitCostCents?: number | null;
    currency?: string | null;
  }): Promise<CanonicalSerialRecord> {
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('serial_numbers')}
           (tenant_id, id, variant_id, location_id, lot_id, serial_number, status, unit_cost_cents, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING tenant_id, id, variant_id, location_id, lot_id, serial_number, status, unit_cost_cents, currency`,
        [
          params.tenantId,
          params.id,
          params.variantId,
          params.locationId ?? null,
          params.lotId ?? null,
          params.serialNumber,
          (params.status || 'AVAILABLE').toUpperCase(),
          params.unitCostCents != null ? Math.trunc(params.unitCostCents) : null,
          params.currency ? params.currency.toUpperCase() : null,
        ]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        variantId: String(r.variant_id),
        locationId: r.location_id != null ? String(r.location_id) : null,
        lotId: r.lot_id != null ? String(r.lot_id) : null,
        serialNumber: String(r.serial_number),
        status: String(r.status),
        unitCostCents: r.unit_cost_cents != null ? Number(r.unit_cost_cents) : null,
        currency: r.currency != null ? String(r.currency) : null,
      };
    });
  }

  async getSerialByNumber(
    tenantId: string,
    serialNumber: string
  ): Promise<CanonicalSerialRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT tenant_id, id, variant_id, location_id, lot_id, serial_number, status, unit_cost_cents, currency
         FROM ${this.tbl('serial_numbers')}
         WHERE tenant_id = $1 AND serial_number = $2`,
        [tenantId, serialNumber]
      );
      if (res.rows.length === 0) return null;
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        variantId: String(r.variant_id),
        locationId: r.location_id != null ? String(r.location_id) : null,
        lotId: r.lot_id != null ? String(r.lot_id) : null,
        serialNumber: String(r.serial_number),
        status: String(r.status),
        unitCostCents: r.unit_cost_cents != null ? Number(r.unit_cost_cents) : null,
        currency: r.currency != null ? String(r.currency) : null,
      };
    });
  }

  // ------------------------------------------------------------------
  // Kits / Bill of Materials
  // ------------------------------------------------------------------

  async setKitComponent(
    tenantId: string,
    kitVariantId: string,
    componentVariantId: string,
    quantity: number | string
  ): Promise<CanonicalKitComponentRecord> {
    if (Number(quantity) <= 0) {
      throw new Error('kit component quantity must be > 0');
    }
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('kit_components')}
           (tenant_id, kit_variant_id, component_variant_id, quantity)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, kit_variant_id, component_variant_id) DO UPDATE
           SET quantity = EXCLUDED.quantity
         RETURNING tenant_id, kit_variant_id, component_variant_id, quantity::text`,
        [tenantId, kitVariantId, componentVariantId, String(quantity)]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        kitVariantId: String(r.kit_variant_id),
        componentVariantId: String(r.component_variant_id),
        quantity: String(r.quantity),
      };
    });
  }

  async listKitComponents(
    tenantId: string,
    kitVariantId: string
  ): Promise<CanonicalKitComponentRecord[]> {
    return this.withTenantTx(tenantId, async (client) => {
      const res = await client.query(
        `SELECT tenant_id, kit_variant_id, component_variant_id, quantity::text
         FROM ${this.tbl('kit_components')}
         WHERE tenant_id = $1 AND kit_variant_id = $2
         ORDER BY component_variant_id ASC`,
        [tenantId, kitVariantId]
      );
      return res.rows.map((r: any) => ({
        tenantId: String(r.tenant_id),
        kitVariantId: String(r.kit_variant_id),
        componentVariantId: String(r.component_variant_id),
        quantity: String(r.quantity),
      }));
    });
  }

  // ------------------------------------------------------------------
  // Procurement (Suppliers & Purchase Orders)
  // ------------------------------------------------------------------

  async upsertSupplier(params: {
    tenantId: string;
    id: string;
    code: string;
    name: string;
    email?: string | null;
    currency?: string;
    active?: boolean;
  }): Promise<CanonicalSupplierRecord> {
    const normEmail = params.email && params.email.trim() ? params.email.trim().toLowerCase() : null;
    return this.withTenantTx(params.tenantId, async (client) => {
      const res = await client.query(
        `INSERT INTO ${this.tbl('suppliers')}
           (tenant_id, id, code, name, email, currency, active)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id, id) DO UPDATE SET
           code = EXCLUDED.code, name = EXCLUDED.name, email = EXCLUDED.email,
           currency = EXCLUDED.currency, active = EXCLUDED.active
         RETURNING tenant_id, id, code, name, email, currency, active`,
        [
          params.tenantId,
          params.id,
          params.code,
          params.name,
          normEmail,
          (params.currency || 'USD').toUpperCase(),
          params.active ?? true,
        ]
      );
      const r = res.rows[0];
      return {
        tenantId: String(r.tenant_id),
        id: String(r.id),
        code: String(r.code),
        name: String(r.name),
        email: r.email != null ? String(r.email) : null,
        currency: String(r.currency),
        active: Boolean(r.active),
      };
    });
  }

  async createPurchaseOrder(params: {
    tenantId: string;
    id: string;
    supplierId: string;
    locationId: string;
    poNumber: string;
    currency: string;
    status?: string;
    lines: Array<{ id?: string; variantId: string; orderedQuantity: number | string; unitCostCents: number }>;
  }): Promise<CanonicalPurchaseOrderRecord> {
    const status = (params.status || 'SUBMITTED').toUpperCase();
    const currency = params.currency.toUpperCase();
    return this.withTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('purchase_orders')}
           (tenant_id, id, supplier_id, location_id, po_number, status, currency)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [params.tenantId, params.id, params.supplierId, params.locationId, params.poNumber, status, currency]
      );
      const createdLines: CanonicalPurchaseOrderLineRecord[] = [];
      for (const ln of params.lines) {
        const lid = ln.id || crypto.randomUUID();
        await client.query(
          `INSERT INTO ${this.tbl('purchase_order_lines')}
             (tenant_id, id, purchase_order_id, variant_id, ordered_quantity, received_quantity, unit_cost_cents)
           VALUES ($1, $2, $3, $4, $5, 0, $6)`,
          [params.tenantId, lid, params.id, ln.variantId, String(ln.orderedQuantity), Math.trunc(ln.unitCostCents)]
        );
        createdLines.push({
          id: lid,
          variantId: ln.variantId,
          orderedQuantity: String(ln.orderedQuantity),
          receivedQuantity: '0',
          unitCostCents: Math.trunc(ln.unitCostCents),
        });
      }
      return {
        tenantId: params.tenantId,
        id: params.id,
        supplierId: params.supplierId,
        locationId: params.locationId,
        poNumber: params.poNumber,
        status,
        currency,
        lines: createdLines,
      };
    });
  }

  async receivePurchaseOrderLine(
    tenantId: string,
    poId: string,
    variantId: string,
    receiveQuantity: number | string
  ): Promise<CanonicalPurchaseOrderRecord> {
    if (Number(receiveQuantity) <= 0) {
      throw new Error('receiveQuantity must be > 0');
    }
    return this.withTenantTx(tenantId, async (client) => {
      const upd = await client.query(
        `UPDATE ${this.tbl('purchase_order_lines')}
         SET received_quantity = received_quantity + $1
         WHERE tenant_id = $2 AND purchase_order_id = $3 AND variant_id = $4`,
        [String(receiveQuantity), tenantId, poId, variantId]
      );
      if ((upd.rowCount || 0) === 0) {
        throw new ExtendedEntityNotFoundError(`PO line not found: ${poId}/${variantId}`);
      }
      const linesRes = await client.query(
        `SELECT id, variant_id, ordered_quantity::text, received_quantity::text, unit_cost_cents
         FROM ${this.tbl('purchase_order_lines')}
         WHERE tenant_id = $1 AND purchase_order_id = $2
         ORDER BY variant_id ASC`,
        [tenantId, poId]
      );
      const allDone = linesRes.rows.every((r: any) => Number(r.received_quantity) >= Number(r.ordered_quantity));
      const newStatus = allDone ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
      const poRes = await client.query(
        `UPDATE ${this.tbl('purchase_orders')} SET status = $1
         WHERE tenant_id = $2 AND id = $3
         RETURNING tenant_id, id, supplier_id, location_id, po_number, status, currency`,
        [newStatus, tenantId, poId]
      );
      const p = poRes.rows[0];
      return {
        tenantId: String(p.tenant_id),
        id: String(p.id),
        supplierId: String(p.supplier_id),
        locationId: String(p.location_id),
        poNumber: String(p.po_number),
        status: String(p.status),
        currency: String(p.currency),
        lines: linesRes.rows.map((r: any) => ({
          id: String(r.id),
          variantId: String(r.variant_id),
          orderedQuantity: String(r.ordered_quantity),
          receivedQuantity: String(r.received_quantity),
          unitCostCents: Number(r.unit_cost_cents),
        })),
      };
    });
  }

  async getPurchaseOrder(
    tenantId: string,
    poId: string
  ): Promise<CanonicalPurchaseOrderRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const poRes = await client.query(
        `SELECT tenant_id, id, supplier_id, location_id, po_number, status, currency
         FROM ${this.tbl('purchase_orders')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, poId]
      );
      if (poRes.rows.length === 0) return null;
      const p = poRes.rows[0];
      const linesRes = await client.query(
        `SELECT id, variant_id, ordered_quantity::text, received_quantity::text, unit_cost_cents
         FROM ${this.tbl('purchase_order_lines')}
         WHERE tenant_id = $1 AND purchase_order_id = $2
         ORDER BY variant_id ASC`,
        [tenantId, poId]
      );
      return {
        tenantId: String(p.tenant_id),
        id: String(p.id),
        supplierId: String(p.supplier_id),
        locationId: String(p.location_id),
        poNumber: String(p.po_number),
        status: String(p.status),
        currency: String(p.currency),
        lines: linesRes.rows.map((r: any) => ({
          id: String(r.id),
          variantId: String(r.variant_id),
          orderedQuantity: String(r.ordered_quantity),
          receivedQuantity: String(r.received_quantity),
          unitCostCents: Number(r.unit_cost_cents),
        })),
      };
    });
  }

  // ------------------------------------------------------------------
  // Stock Transfers
  // ------------------------------------------------------------------

  async createTransfer(params: {
    tenantId: string;
    id: string;
    fromLocationId: string;
    toLocationId: string;
    status?: string;
    lines: Array<{ id?: string; variantId: string; quantity: number | string }>;
  }): Promise<CanonicalTransferRecord> {
    const status = (params.status || 'IN_TRANSIT').toUpperCase();
    return this.withTenantTx(params.tenantId, async (client) => {
      await client.query(
        `INSERT INTO ${this.tbl('transfers')}
           (tenant_id, id, from_location_id, to_location_id, status, shipped_at)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $5 = 'IN_TRANSIT' THEN now() ELSE NULL END)`,
        [params.tenantId, params.id, params.fromLocationId, params.toLocationId, status]
      );
      const createdLines: CanonicalTransferLineRecord[] = [];
      for (const ln of params.lines) {
        const lid = ln.id || crypto.randomUUID();
        await client.query(
          `INSERT INTO ${this.tbl('transfer_lines')}
             (tenant_id, id, transfer_id, variant_id, quantity, received_quantity)
           VALUES ($1, $2, $3, $4, $5, 0)`,
          [params.tenantId, lid, params.id, ln.variantId, String(ln.quantity)]
        );
        createdLines.push({
          id: lid,
          variantId: ln.variantId,
          quantity: String(ln.quantity),
          receivedQuantity: '0',
        });
      }
      return {
        tenantId: params.tenantId,
        id: params.id,
        fromLocationId: params.fromLocationId,
        toLocationId: params.toLocationId,
        status,
        lines: createdLines,
      };
    });
  }

  async receiveTransferLine(
    tenantId: string,
    transferId: string,
    variantId: string,
    receiveQuantity: number | string
  ): Promise<CanonicalTransferRecord> {
    if (Number(receiveQuantity) <= 0) {
      throw new Error('receiveQuantity must be > 0');
    }
    return this.withTenantTx(tenantId, async (client) => {
      const upd = await client.query(
        `UPDATE ${this.tbl('transfer_lines')}
         SET received_quantity = received_quantity + $1
         WHERE tenant_id = $2 AND transfer_id = $3 AND variant_id = $4`,
        [String(receiveQuantity), tenantId, transferId, variantId]
      );
      if ((upd.rowCount || 0) === 0) {
        throw new ExtendedEntityNotFoundError(`Transfer line not found: ${transferId}/${variantId}`);
      }
      const linesRes = await client.query(
        `SELECT id, variant_id, quantity::text, received_quantity::text
         FROM ${this.tbl('transfer_lines')}
         WHERE tenant_id = $1 AND transfer_id = $2
         ORDER BY variant_id ASC`,
        [tenantId, transferId]
      );
      const allDone = linesRes.rows.every((r: any) => Number(r.received_quantity) >= Number(r.quantity));
      const tRes = allDone
        ? await client.query(
            `UPDATE ${this.tbl('transfers')}
             SET status = 'RECEIVED', received_at = now()
             WHERE tenant_id = $1 AND id = $2
             RETURNING tenant_id, id, from_location_id, to_location_id, status`,
            [tenantId, transferId]
          )
        : await client.query(
            `SELECT tenant_id, id, from_location_id, to_location_id, status
             FROM ${this.tbl('transfers')}
             WHERE tenant_id = $1 AND id = $2`,
            [tenantId, transferId]
          );
      const t = tRes.rows[0];
      return {
        tenantId: String(t.tenant_id),
        id: String(t.id),
        fromLocationId: String(t.from_location_id),
        toLocationId: String(t.to_location_id),
        status: String(t.status),
        lines: linesRes.rows.map((r: any) => ({
          id: String(r.id),
          variantId: String(r.variant_id),
          quantity: String(r.quantity),
          receivedQuantity: String(r.received_quantity),
        })),
      };
    });
  }

  async getTransfer(
    tenantId: string,
    transferId: string
  ): Promise<CanonicalTransferRecord | null> {
    return this.withTenantTx(tenantId, async (client) => {
      const tRes = await client.query(
        `SELECT tenant_id, id, from_location_id, to_location_id, status
         FROM ${this.tbl('transfers')}
         WHERE tenant_id = $1 AND id = $2`,
        [tenantId, transferId]
      );
      if (tRes.rows.length === 0) return null;
      const t = tRes.rows[0];
      const linesRes = await client.query(
        `SELECT id, variant_id, quantity::text, received_quantity::text
         FROM ${this.tbl('transfer_lines')}
         WHERE tenant_id = $1 AND transfer_id = $2
         ORDER BY variant_id ASC`,
        [tenantId, transferId]
      );
      return {
        tenantId: String(t.tenant_id),
        id: String(t.id),
        fromLocationId: String(t.from_location_id),
        toLocationId: String(t.to_location_id),
        status: String(t.status),
        lines: linesRes.rows.map((r: any) => ({
          id: String(r.id),
          variantId: String(r.variant_id),
          quantity: String(r.quantity),
          receivedQuantity: String(r.received_quantity),
        })),
      };
    });
  }
}
