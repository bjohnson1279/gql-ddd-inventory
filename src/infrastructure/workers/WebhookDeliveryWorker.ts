import { prisma } from '../persistence/prismaClient';
import crypto from 'crypto';
import { validateOutboundUrl } from '../../utils/urlValidator';
import { decryptString } from '../utils/security';

export class WebhookDeliveryWorker {
  private static isRunning = false;
  private static timer: NodeJS.Timeout | null = null;

  public static start(intervalMs = 2000) {
    if (this.timer) return;
    this.timer = setInterval(() => this.processPendingDeliveries(), intervalMs);
    console.log(`[WebhookDeliveryWorker] Started background worker (polling every ${intervalMs}ms)`);
  }

  public static stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    console.log('[WebhookDeliveryWorker] Stopped background worker');
  }

  public static async processPendingDeliveries() {
    if (this.isRunning) return;
    this.isRunning = true;

    try {
      const deliveries = await prisma.webhookDelivery.findMany({
        where: {
          status: 'Pending',
          nextAttemptAt: {
            lte: new Date()
          }
        },
        orderBy: { createdAt: 'asc' },
        take: 10,
      });

      if (deliveries.length === 0) return;

      // ⚡ Bolt: Consolidated .map() and new Set() into a single loop to avoid intermediate O(N) array allocation
      const deliveryIds: Array<typeof deliveries[0]['id']> = [];
      const subscriptionIdsSet = new Set<string>();
      for (const d of deliveries) {
        deliveryIds.push(d.id);
        subscriptionIdsSet.add(d.subscriptionId);
      }
      const subscriptionIds = Array.from(subscriptionIdsSet);

      const [subscriptions] = await Promise.all([
        prisma.webhookSubscription.findMany({
          where: { id: { in: subscriptionIds as string[] } }
        }),
        prisma.webhookDelivery.updateMany({
          where: { id: { in: deliveryIds } },
          data: { status: 'Processing' },
        })
      ]);

      const subscriptionMap = new Map<string, any>();
      for (const s of subscriptions) subscriptionMap.set(s.id, s);

      const results = await Promise.all(deliveries.map(async (delivery: any) => {
        try {
          const subscription: any = subscriptionMap.get(delivery.subscriptionId);

          if (!subscription || !subscription.isActive) {
            throw new Error(`Subscription ${delivery.subscriptionId} not found or inactive`);
          }

          // SSRF Protection: Validate target URL
          try {
            if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
              validateOutboundUrl(subscription.targetUrl);
            } else {
              // In test/dev we still need basic protocol checking
              if (typeof subscription.targetUrl !== 'string') throw new Error('URL must be a string');
              const parsedUrl = new URL(subscription.targetUrl);
              if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
                throw new Error(`Invalid URL protocol. Only http and https are allowed.`);
              }
            }
          } catch (e: any) {
            throw new Error(e.message || 'Invalid URL format');
          }

          // Calculate signature
          const hmac = crypto.createHmac('sha256', decryptString(subscription.secret));
          const signature = hmac.update(delivery.payload).digest('hex');

          // Send POST request
          const response = await fetch(subscription.targetUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-Webhook-Signature-256': signature,
              'X-Webhook-Event': delivery.eventType
            },
            body: delivery.payload,
            redirect: 'error',
            signal: AbortSignal.timeout(5000)
          });

          if (!response.ok) {
            throw new Error(`HTTP Error Status: ${response.status}`);
          }

          console.log(`[WebhookDeliveryWorker] Successfully delivered webhook ${delivery.id} to ${subscription.targetUrl}`);
          return {
            id: delivery.id,
            data: {
              status: 'Success',
              attempts: delivery.attempts + 1,
              processedAt: new Date()
            }
          };
        } catch (err: any) {
          const nextAttempts = delivery.attempts + 1;
          const backoffMs = Math.min(Math.pow(2, nextAttempts) * 1000, 24 * 60 * 60 * 1000);
          const nextAttemptAt = new Date(Date.now() + backoffMs);
          const nextStatus = nextAttempts >= 5 ? 'Failed' : 'Pending';

          console.error(`[WebhookDeliveryWorker] Failed to deliver webhook ${delivery.id}:`, err.message);

          // Get tenantId from subscription if available
          const subscription: any = subscriptionMap.get(delivery.subscriptionId);
          const tenantId: string | undefined = (delivery as any).tenantId || subscription?.tenantId;

          // Publish failed webhook event to the owning tenant's subscribers only
          if (tenantId) try {
            const { pubsub } = require('../graphql/pubsub');
            pubsub.publish(`WEBHOOK_FAILED_${tenantId}`, {
              webhookDeliveryFailed: {
                id: delivery.id,
                targetUrl: subscription ? subscription.targetUrl : 'unknown',
                eventType: delivery.eventType,
                payload: delivery.payload,
                errorMessage: err.message,
                attemptCount: nextAttempts
              }
            });
          } catch (pubSubErr) {
            console.error('Failed to publish webhook failure to pubsub:', pubSubErr);
          }

          return {
            id: delivery.id,
            data: {
              status: nextStatus,
              attempts: nextAttempts,
              lastError: err.message,
              nextAttemptAt
            }
          };
        }
      }));

      // ⚡ Bolt: Consolidated .filter() and .map() chains into a single pass
      const updateOps: Array<ReturnType<typeof prisma.webhookDelivery.update>> = [];
      for (const res of results) {
        if (res && res.id) {
          updateOps.push(
            prisma.webhookDelivery.update({
              where: { id: res.id },
              data: res.data
            })
          );
        }
      }

      if (updateOps.length > 0) {
        try {
          if (typeof prisma.$transaction === 'function') {
            await prisma.$transaction(updateOps);
          } else {
            await Promise.all(updateOps);
          }
        } catch (txErr) {
          console.error('[WebhookDeliveryWorker] Transaction batch update failed, falling back to individual updates:', txErr);
          await Promise.all(updateOps);
        }
      }
    } catch (error) {
      console.error('[WebhookDeliveryWorker] Error in background worker loop:', error);
    } finally {
      this.isRunning = false;
    }
  }
}
