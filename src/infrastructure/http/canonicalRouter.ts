import express, { Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import {
  InsufficientStockError,
  OptimisticConcurrencyError,
} from '../canonical/CanonicalCatalogStockRepository';
import {
  ExtendedEntityNotFoundError,
  InsufficientCostLayersError,
} from '../canonical/CanonicalExtendedFeaturesRepository';
import { JournalBalanceError } from '../canonical/CanonicalJournalsOutboxRepository';
import {
  CanonicalStorageRuntime,
  getCanonicalRuntime,
  loadCanonicalStorageConfig,
} from '../canonical/CanonicalStorageRuntime';

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.trim() === '') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('FATAL ERROR: JWT_SECRET environment variable is not set.');
    }
    return 'fallback-jwt-secret-key-123!';
  }
  return secret;
}

function requireCanonicalContext(
  req: Request,
  res: Response
): { tenantId: string; runtime: CanonicalStorageRuntime } | null {
  const authHeader = req.headers.authorization || (req.headers.Authorization as string | undefined) || '';
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Invalid or missing bearer token' });
    return null;
  }
  let tenantId = '';
  try {
    const decoded = jwt.verify(authHeader.substring(7), getJwtSecret(), {
      algorithms: ['HS256'],
    }) as any;
    tenantId = typeof decoded?.tenantId === 'string' ? decoded.tenantId.trim() : '';
  } catch {
    res.status(401).json({ error: 'Invalid or expired bearer token' });
    return null;
  }
  if (!tenantId) {
    res.status(401).json({ error: 'Token missing tenantId claim' });
    return null;
  }
  const headerTenant = req.headers['x-tenant-id'];
  if (typeof headerTenant === 'string' && headerTenant !== tenantId) {
    res.status(403).json({ error: 'Tenant ID mismatch' });
    return null;
  }
  const runtime = getCanonicalRuntime();
  if (!runtime) {
    res.status(503).json({ error: 'Canonical storage mode is not enabled (STORAGE_MODE!=canonical)' });
    return null;
  }
  return { tenantId, runtime };
}

export function createCanonicalRouter(): Router {
  const router = express.Router();
  const canonicalLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 1000,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: 'Too many requests from this IP, please try again after 15 minutes',
  });
  router.use(canonicalLimiter);
  router.use(express.json({ limit: '2mb' }));

  router.get('/status', (req, res) => {
    const ctx = requireCanonicalContext(req, res);
    if (!ctx) return;
    const cfg = loadCanonicalStorageConfig();
    res.json({ storageMode: cfg.storageMode, canonicalSchema: cfg.schema });
  });

  router.post('/tenants', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const tenant = await ctx.runtime.identity.upsertTenant(
        ctx.tenantId,
        body.name,
        body.sourceMetadata
      );
      if (body.locationId) {
        await ctx.runtime.catalogStock.ensureTenantAndLocation(
          ctx.tenantId,
          body.name,
          body.locationId,
          body.locationName || body.locationId
        );
      }
      res.json(tenant);
    } catch (err) {
      next(err);
    }
  });

  router.post('/catalog/variants', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const variant = await ctx.runtime.catalogStock.upsertProductAndVariant({
        tenantId: ctx.tenantId,
        productId: body.productId,
        productName: body.productName,
        variantId: body.variantId,
        sku: body.sku,
        variantName: body.variantName || body.productName,
        priceCents: Number(body.priceCents ?? 0),
        currency: body.currency || 'USD',
        baseUnit: body.baseUnit || 'each',
      });
      if (body.primaryBarcode) {
        await ctx.runtime.catalogStock.assignBarcode(
          ctx.tenantId,
          body.variantId,
          String(body.primaryBarcode),
          true
        );
      }
      res.json(variant);
    } catch (err) {
      next(err);
    }
  });

  router.get('/stock/sku/:sku/:locationId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const stock = await ctx.runtime.catalogStock.getStockBySku(
        ctx.tenantId,
        req.params.sku,
        req.params.locationId
      );
      if (!stock) {
        res.status(404).json({ error: 'Stock record not found' });
        return;
      }
      res.json(stock);
    } catch (err) {
      next(err);
    }
  });

  router.post('/stock/receive', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const stock = await ctx.runtime.catalogStock.receiveStock({
        tenantId: ctx.tenantId,
        variantId: body.variantId,
        locationId: body.locationId,
        quantity: body.quantity,
        mutationId: body.mutationId,
        reason: body.reason || 'receive',
        expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
      });
      res.json(stock);
    } catch (err: any) {
      if (err instanceof OptimisticConcurrencyError) {
        res.status(409).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/stock/dispatch', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const stock = await ctx.runtime.catalogStock.dispatchStock({
        tenantId: ctx.tenantId,
        variantId: body.variantId,
        locationId: body.locationId,
        quantity: body.quantity,
        mutationId: body.mutationId,
        reason: body.reason || 'dispatch',
        expectedVersion: body.expectedVersion !== undefined ? Number(body.expectedVersion) : undefined,
      });
      res.json(stock);
    } catch (err: any) {
      if (err instanceof OptimisticConcurrencyError || err instanceof InsufficientStockError) {
        res.status(409).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/journals', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const journal = await ctx.runtime.journalsOutbox.postJournal({
        tenantId: ctx.tenantId,
        journalId: body.journalId,
        entryDate: body.entryDate,
        description: body.description,
        accountingMethod: body.accountingMethod || 'ACCRUAL',
        currency: body.currency || 'USD',
        actorId: body.actorId || 'system',
        kind: body.kind || 'MANUAL',
        sourceId: body.sourceId,
        referenceId: body.referenceId,
        lines: body.lines || [],
      });
      res.json(journal);
    } catch (err: any) {
      if (err instanceof JournalBalanceError) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/journals/:journalId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const journal = await ctx.runtime.journalsOutbox.getJournal(ctx.tenantId, req.params.journalId);
      if (!journal) {
        res.status(404).json({ error: 'Journal not found' });
        return;
      }
      res.json(journal);
    } catch (err) {
      next(err);
    }
  });

  router.post('/outbox', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const ev = await ctx.runtime.journalsOutbox.appendOutboxEvent({
        tenantId: ctx.tenantId,
        streamId: body.streamId,
        aggregateType: body.aggregateType,
        aggregateId: body.aggregateId,
        eventType: body.eventType,
        payload: body.payload,
        eventId: body.eventId,
      });
      res.json(ev);
    } catch (err) {
      next(err);
    }
  });

  router.post('/identity/permissions', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const perm = await ctx.runtime.identity.upsertPermission(ctx.tenantId, body.id, body.sourceMetadata);
      res.json(perm);
    } catch (err) {
      next(err);
    }
  });

  router.post('/identity/roles', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const role = await ctx.runtime.identity.upsertRole(
        ctx.tenantId,
        body.id,
        body.name,
        body.sourceMetadata
      );
      for (const permId of body.permissions || []) {
        await ctx.runtime.identity.upsertPermission(ctx.tenantId, permId);
        await ctx.runtime.identity.grantPermissionToRole(ctx.tenantId, body.id, permId);
      }
      res.json(role);
    } catch (err) {
      next(err);
    }
  });

  router.post('/identity/users', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      const user = await ctx.runtime.identity.createUser(ctx.tenantId, {
        id: body.id,
        email: body.email,
        passwordHash: body.passwordHash,
        active: body.active,
        displayName: body.displayName,
        sourceMetadata: body.sourceMetadata,
      });
      let projectedRole = user.role;
      for (const roleId of body.roleIds || []) {
        projectedRole = await ctx.runtime.identity.assignRoleToUser(ctx.tenantId, body.id, roleId);
      }
      res.json({ ...user, role: projectedRole });
    } catch (err) {
      next(err);
    }
  });

  router.get('/identity/users/:userId/permissions/:permissionId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const allowed = await ctx.runtime.identity.hasPermission(
        ctx.tenantId,
        req.params.userId,
        req.params.permissionId
      );
      res.json({
        tenantId: ctx.tenantId,
        userId: req.params.userId,
        permissionId: req.params.permissionId,
        allowed,
      });
    } catch (err) {
      next(err);
    }
  });

  // ------------------------------------------------------------------
  // Migration 0004 Extended Feature Stores
  // ------------------------------------------------------------------

  router.post('/periods', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.createAccountingPeriod({
          tenantId: ctx.tenantId,
          id: body.id,
          name: body.name,
          startDate: body.startDate,
          endDate: body.endDate,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/periods/:periodId/close', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const closed = await ctx.runtime.extendedFeatures.closeAccountingPeriod(
        ctx.tenantId,
        req.params.periodId,
        (req.body || {}).closedBy
      );
      if (!closed) {
        res.status(404).json({ error: 'Accounting period not found' });
        return;
      }
      res.json(closed);
    } catch (err) {
      next(err);
    }
  });

  router.get('/periods/:periodId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const period = await ctx.runtime.extendedFeatures.getAccountingPeriod(ctx.tenantId, req.params.periodId);
      if (!period) {
        res.status(404).json({ error: 'Accounting period not found' });
        return;
      }
      res.json(period);
    } catch (err) {
      next(err);
    }
  });

  router.post('/cost-layers', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.addCostLayer({
          tenantId: ctx.tenantId,
          id: body.id,
          variantId: body.variantId,
          locationId: body.locationId,
          quantity: body.quantity,
          unitCostCents: Number(body.unitCostCents),
          currency: body.currency,
          method: body.method,
          sourceMovementId: body.sourceMovementId,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/cost-layers/consume', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.consumeCostLayers({
          tenantId: ctx.tenantId,
          variantId: body.variantId,
          locationId: body.locationId,
          quantity: body.quantity,
          method: body.method,
        })
      );
    } catch (err: any) {
      if (err instanceof InsufficientCostLayersError) {
        res.status(409).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.post('/lots', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.upsertLot({
          tenantId: ctx.tenantId,
          id: body.id,
          variantId: body.variantId,
          locationId: body.locationId,
          lotNumber: body.lotNumber,
          quantity: body.quantity,
          status: body.status,
          manufacturedAt: body.manufacturedAt,
          expiresAt: body.expiresAt,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/serials', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.registerSerial({
          tenantId: ctx.tenantId,
          id: body.id,
          variantId: body.variantId,
          serialNumber: body.serialNumber,
          locationId: body.locationId,
          lotId: body.lotId,
          status: body.status,
          unitCostCents: body.unitCostCents,
          currency: body.currency,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/serials/:serialNumber', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const sn = await ctx.runtime.extendedFeatures.getSerialByNumber(ctx.tenantId, req.params.serialNumber);
      if (!sn) {
        res.status(404).json({ error: 'Serial number not found' });
        return;
      }
      res.json(sn);
    } catch (err) {
      next(err);
    }
  });

  router.post('/kits/components', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.setKitComponent(
          ctx.tenantId,
          body.kitVariantId,
          body.componentVariantId,
          body.quantity
        )
      );
    } catch (err) {
      next(err);
    }
  });

  router.get('/kits/:kitVariantId/components', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      res.json(await ctx.runtime.extendedFeatures.listKitComponents(ctx.tenantId, req.params.kitVariantId));
    } catch (err) {
      next(err);
    }
  });

  router.post('/suppliers', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.upsertSupplier({
          tenantId: ctx.tenantId,
          id: body.id,
          code: body.code,
          name: body.name,
          email: body.email,
          currency: body.currency,
          active: body.active,
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/purchase-orders', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.createPurchaseOrder({
          tenantId: ctx.tenantId,
          id: body.id,
          supplierId: body.supplierId,
          locationId: body.locationId,
          poNumber: body.poNumber,
          currency: body.currency || 'USD',
          status: body.status,
          lines: body.lines || [],
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/purchase-orders/:poId/receive', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.receivePurchaseOrderLine(
          ctx.tenantId,
          req.params.poId,
          body.variantId,
          body.quantity
        )
      );
    } catch (err: any) {
      if (err instanceof ExtendedEntityNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/purchase-orders/:poId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const po = await ctx.runtime.extendedFeatures.getPurchaseOrder(ctx.tenantId, req.params.poId);
      if (!po) {
        res.status(404).json({ error: 'Purchase order not found' });
        return;
      }
      res.json(po);
    } catch (err) {
      next(err);
    }
  });

  router.post('/transfers', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.createTransfer({
          tenantId: ctx.tenantId,
          id: body.id,
          fromLocationId: body.fromLocationId,
          toLocationId: body.toLocationId,
          status: body.status,
          lines: body.lines || [],
        })
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/transfers/:transferId/receive', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const body = req.body || {};
      res.json(
        await ctx.runtime.extendedFeatures.receiveTransferLine(
          ctx.tenantId,
          req.params.transferId,
          body.variantId,
          body.quantity
        )
      );
    } catch (err: any) {
      if (err instanceof ExtendedEntityNotFoundError) {
        res.status(404).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  router.get('/transfers/:transferId', async (req, res, next) => {
    try {
      const ctx = requireCanonicalContext(req, res);
      if (!ctx) return;
      const tr = await ctx.runtime.extendedFeatures.getTransfer(ctx.tenantId, req.params.transferId);
      if (!tr) {
        res.status(404).json({ error: 'Transfer not found' });
        return;
      }
      res.json(tr);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
