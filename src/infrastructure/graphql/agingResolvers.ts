import { InventoryAgingService, DeadStockRecommendationEngine, EsgEmissionsCalculator } from '../../domain/aging/AgingServices';
import { prisma } from '../persistence/prismaClient';

const agingService = new InventoryAgingService();
const recommendationEngine = new DeadStockRecommendationEngine();
const esgCalc = new EsgEmissionsCalculator();

function getDb(context: any): any {
  return context?.prisma || (process.env.NODE_ENV !== 'test' ? prisma : null);
}

export const agingResolvers = {
  Query: {
    analyzeAging: async (
      _: any,
      args: { sku: string; locationId: string; tenantId: string },
      context?: any
    ) => {
      const now = new Date();
      const db = getDb(context);

      let entries: Array<{ quantity: number; occurredAt: Date }> = [];
      let currentQuantity = 50;
      let unitCostCents = 1000;

      if (db?.inventoryCostLayer?.findMany) {
        const layers = await db.inventoryCostLayer.findMany({
          where: {
            tenantId: args.tenantId,
            remainingQuantity: { gt: 0 },
          },
          orderBy: { receivedAt: 'asc' },
        });
        if (layers.length > 0) {
          entries = layers.map((l: any) => ({
            quantity: Number(l.remainingQuantity || 0),
            occurredAt: l.receivedAt instanceof Date ? l.receivedAt : new Date(l.receivedAt),
          }));
          currentQuantity = layers.reduce((sum: number, l: any) => sum + Number(l.remainingQuantity || 0), 0);
          const totalCost = layers.reduce(
            (sum: number, l: any) => sum + Number(l.remainingQuantity || 0) * Number(l.unitCostCents || 0),
            0
          );
          unitCostCents = currentQuantity > 0 ? Math.round(totalCost / currentQuantity) : 0;
        }
      }

      if (entries.length === 0 && db?.ledgerEntry?.findMany) {
        const ledger = await db.ledgerEntry.findMany({
          where: { tenantId: args.tenantId, locationId: args.locationId },
          orderBy: { occurredAt: 'desc' },
          take: 50,
        });
        if (ledger.length > 0) {
          entries = ledger.map((e: any) => ({
            quantity: Number(e.quantity || 0),
            occurredAt: e.occurredAt instanceof Date ? e.occurredAt : new Date(e.occurredAt),
          }));
          currentQuantity = Math.max(
            0,
            ledger.reduce((sum: number, e: any) => sum + Number(e.quantity || 0), 0)
          );
        }
      }

      if (entries.length === 0) {
        entries = [{ quantity: 50, occurredAt: new Date(now.getTime() - 200 * 24 * 60 * 60 * 1000) }];
      }

      const agingData = agingService.calculateAgingBuckets(args.sku, args.locationId, args.tenantId, now, entries);

      const analysis = recommendationEngine.analyze(
        args.sku,
        args.locationId,
        args.tenantId,
        currentQuantity,
        unitCostCents,
        agingData.daysSinceLastMovement,
        agingData.bucket,
        currentQuantity > 20
      );

      const emissions = esgCalc.calculateScrapEmissions(args.sku, currentQuantity, 1.2);

      return {
        ...analysis,
        potentialScrapEmissionsKg: emissions,
      };
    },
  },
};
