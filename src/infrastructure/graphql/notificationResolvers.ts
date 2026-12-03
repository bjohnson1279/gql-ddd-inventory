import crypto from 'crypto';
import { NotificationInboxService } from '../../domain/notification/NotificationServices';
import { Notification, NotificationCategory, NotificationSeverity, NotificationStatus } from '../../domain/notification/NotificationEntities';
import { prisma } from '../persistence/prismaClient';

// In-memory service retained for unit-test injection and domain transitions
export const notificationInboxService = new NotificationInboxService([]);

function getNotificationAuth(context: any): { userId?: string; tenantId: string } {
  const auth = context?.auth;
  if (!auth) {
    throw new Error('Authentication required: Access token is missing or invalid.');
  }
  const tenantId = auth.tenantId;
  if (!tenantId) {
    throw new Error('Unauthorized: Tenant identification missing from context.');
  }
  const userId = auth.userId || auth.actorId;
  return { userId, tenantId };
}

function getDb(context: any): any {
  return context?.prisma || (process.env.NODE_ENV !== 'test' ? prisma : null);
}

export const notificationResolvers = {
  Query: {
    unreadNotificationCount: async (_: any, args: { userId: string }, context: any) => {
      const { tenantId } = getNotificationAuth(context);
      const db = getDb(context);

      if (db?.notification?.count) {
        return await db.notification.count({
          where: { tenantId, isRead: false },
        });
      }

      let count = 0;
      for (const n of notificationInboxService.notifications) {
        if (n.tenantId === tenantId && n.userId === args.userId && n.status === 'UNREAD') {
          count++;
        }
      }
      return count;
    },
  },
  Mutation: {
    markNotificationRead: async (_: any, args: { notificationId: string; userId: string }, context: any) => {
      const { tenantId } = getNotificationAuth(context);
      const db = getDb(context);

      if (db?.notification?.findFirst) {
        const existing = await db.notification.findFirst({
          where: { id: args.notificationId, tenantId },
        });
        if (!existing) throw new Error('Notification not found or access denied');
        await db.notification.update({
          where: { id: args.notificationId },
          data: { isRead: true },
        });
        return true;
      }

      const notif = notificationInboxService.notifications.find(
        (n) => n.id === args.notificationId && n.userId === args.userId && n.tenantId === tenantId
      );
      if (!notif) throw new Error('Notification not found or access denied');
      return notificationInboxService.markAsRead(args.notificationId, args.userId);
    },
    snoozeNotification: async (_: any, args: { notificationId: string; userId: string; hours: number }, context: any) => {
      const { tenantId } = getNotificationAuth(context);
      const db = getDb(context);

      if (db?.notification?.findFirst) {
        const existing = await db.notification.findFirst({
          where: { id: args.notificationId, tenantId },
        });
        if (!existing) throw new Error('Notification not found or access denied');
        await db.notification.update({
          where: { id: args.notificationId },
          data: { type: `snoozed:${args.hours}h` },
        });
        return true;
      }

      const notif = notificationInboxService.notifications.find(
        (n) => n.id === args.notificationId && n.userId === args.userId && n.tenantId === tenantId
      );
      if (!notif) throw new Error('Notification not found or access denied');
      return notificationInboxService.snooze(args.notificationId, args.userId, args.hours);
    },
    escalateNotification: async (
      _: any,
      args: { notificationId: string; userId: string; targetManagerId: string },
      context: any
    ) => {
      const { tenantId } = getNotificationAuth(context);
      const db = getDb(context);

      if (db?.notification?.findFirst) {
        const existing = await db.notification.findFirst({
          where: { id: args.notificationId, tenantId },
        });
        if (!existing) throw new Error('Notification not found or access denied');

        const escalatedId = crypto.randomUUID();
        const created = await db.notification.create({
          data: {
            id: escalatedId,
            tenantId,
            title: `ESCALATED: ${existing.title || 'Alert'}`,
            message: existing.message,
            type: 'CRITICAL',
            isRead: false,
          },
        });
        return new Notification(
          created.id,
          tenantId,
          args.targetManagerId,
          NotificationCategory.SYSTEM_ANOMALY,
          NotificationSeverity.CRITICAL,
          created.message,
          { escalatedFrom: args.notificationId },
          NotificationStatus.UNREAD,
          created.createdAt || new Date()
        );
      }

      const notif = notificationInboxService.notifications.find(
        (n) => n.id === args.notificationId && n.userId === args.userId && n.tenantId === tenantId
      );
      if (!notif) throw new Error('Notification not found or access denied');
      return notificationInboxService.escalate(args.notificationId, args.userId, args.targetManagerId);
    },
  },
  Notification: {
    createdAt: (parent: Notification) => parent.createdAt.toISOString(),
    snoozedUntil: (parent: Notification) => (parent.snoozedUntil ? parent.snoozedUntil.toISOString() : null),
  },
};
