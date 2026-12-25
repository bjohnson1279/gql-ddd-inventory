import { createServer } from 'http';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import { ApolloServerPluginDrainHttpServer } from '@apollo/server/plugin/drainHttpServer';
import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import cors from 'cors';
import bodyParser from 'body-parser';
import { WebSocketServer } from 'ws';
import { useServer } from 'graphql-ws/use/ws';
import { makeExecutableSchema } from '@graphql-tools/schema';

export interface AuthTokenPayload {
  tenantId: string;
  actorId: string;
  role: string;
}

import { getCorsAllowedOrigins } from './infrastructure/http/corsConfig';
import { createCanonicalRouter } from './infrastructure/http/canonicalRouter';
import { closeCanonicalRuntime, getCanonicalRuntime, loadCanonicalStorageConfig } from './infrastructure/canonical/CanonicalStorageRuntime';
import { typeDefs } from './infrastructure/graphql/typeDefs';
import { resolvers } from './infrastructure/graphql/resolvers';
import { crdtTypeDefs } from './infrastructure/graphql/crdtTypeDefs';
import { crdtResolvers } from './infrastructure/graphql/crdtResolvers';
import { autonomousTypeDefs } from './infrastructure/graphql/autonomousTypeDefs';
import { autonomousResolvers } from './infrastructure/graphql/autonomousResolvers';
import { reportTypeDefs } from './infrastructure/graphql/reportTypeDefs';
import { reportResolvers } from './infrastructure/graphql/reportResolvers';
import { shopifyWebhookHandler } from './infrastructure/webhooks/shopifyWebhookHandler';
import { createDataLoaders } from './infrastructure/graphql/dataloaders';
import { depthLimitRule, complexityLimitRule } from './infrastructure/graphql/guardrails';
import { prisma, prismaContext, getTenantPrisma, globalPrisma, MULTI_TENANT_MODE, getTenantConnectionPool, getTenantRegistry } from './infrastructure/persistence/prismaClient';
import { TenantProvisioner } from './infrastructure/persistence/TenantProvisioner';
import { enableRowLevelSecurity } from './infrastructure/persistence/rls';
import { WebhookWorker } from './infrastructure/workers/WebhookWorker';
import { OutboxWorker } from './infrastructure/workers/OutboxWorker';
import { AuditWorker } from './infrastructure/workers/AuditWorker';
import { WebhookDeliveryWorker } from './infrastructure/workers/WebhookDeliveryWorker';

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim() === '') {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('FATAL ERROR: JWT_SECRET environment variable is not set.');
  }
}
const JWT_SECRET = process.env.JWT_SECRET || 'fallback-jwt-secret-key-123!';

const SHOPIFY_WEBHOOK_SECRET = process.env.SHOPIFY_WEBHOOK_SECRET;
if (!SHOPIFY_WEBHOOK_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('FATAL ERROR: SHOPIFY_WEBHOOK_SECRET environment variable is not set.');
}

function setupWebSocketServer(httpServer: any, schema: any) {
  // Set up WebSocket server
  const wsServer = new WebSocketServer({
    server: httpServer,
    path: '/graphql',
  });

  // Integrate WebSocket server with graphql-ws
  return useServer(
    {
      schema,
      // Inject auth context into subscription connections
      // Refuse the subscription handshake outright for a token without a tenant.
      onConnect: (ctx: any) => {
        const connectionParams = ctx.connectionParams || {};
        const authHeader = connectionParams.Authorization || connectionParams.authorization;
        return verifyBearer(authHeader, JWT_SECRET as string).kind !== 'tenantless';
      },
      context: async (ctx: any) => {
        // Connection params carry the Authorization header during WebSockets handshakes
        const connectionParams = ctx.connectionParams || {};
        const authHeader = connectionParams.Authorization || connectionParams.authorization;
        const verified = verifyBearer<AuthTokenPayload>(authHeader, JWT_SECRET as string);
        const auth: AuthTokenPayload | undefined = verified.kind === 'ok' ? verified.auth : undefined;
        const activePrisma = auth?.tenantId ? getTenantPrisma(globalPrisma, auth.tenantId) : globalPrisma;
        return {
          auth,
          prisma: activePrisma,
          loaders: createDataLoaders(activePrisma),
        };
      },
    },
    wsServer
  );
}

async function setupApolloServer(schema: any, httpServer: any, serverCleanup: any) {
  // Set up Apollo Server
  const server = new ApolloServer({
    schema,
    formatError: (formattedError: any) => {
      // Security fix: Strip stack traces from error responses to prevent information leakage
      if (process.env.NODE_ENV === 'production') {
        if (formattedError.extensions) {
          if (formattedError.extensions.exception) {
            delete formattedError.extensions.exception;
          }
          delete formattedError.extensions.stacktrace;
        }
        return formattedError;
      }

      if (formattedError.extensions) {
        if (formattedError.extensions.exception) {
          delete formattedError.extensions.exception.stacktrace;
        }
        delete formattedError.extensions.stacktrace;
      }
      return formattedError;
    },
    validationRules: [
      depthLimitRule(5),
      complexityLimitRule(100)
    ],
    plugins: [
      ...(httpServer ? [ApolloServerPluginDrainHttpServer({ httpServer })] : []),
      ...(serverCleanup
        ? [
            {
              async serverWillStart() {
                return {
                  async drainServer() {
                    await serverCleanup.dispose();
                  },
                };
              },
            },
          ]
        : []),
    ],
  });

  await server.start();
  return server;
}

import { traceMiddleware } from './infrastructure/http/middleware/traceMiddleware';
import { tenantAuthMiddleware, getRequestAuth } from './infrastructure/http/middleware/tenantAuthMiddleware';
import { verifyBearer } from './infrastructure/auth/tenantToken';

function applyExpressMiddleware(app: express.Express, server: ApolloServer) {
  if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: 1000, // Limit each IP to 1000 requests per window (here, per 15 minutes).
    standardHeaders: 'draft-7', // draft-6: RateLimit-* headers; draft-7: combined RateLimit header
    legacyHeaders: false, // Disable the X-RateLimit-* headers.
    message: 'Too many requests from this IP, please try again after 15 minutes'
  });

  const webhookLimiter = rateLimit({
    windowMs: 1 * 60 * 1000, // 1 minute
    limit: 100, // Limit each IP to 100 requests per window
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: 'Too many webhook requests from this IP, please try again after 1 minute'
  });

  // Healthcheck endpoints for container probes and conformance tests
  app.get(['/api/health', '/health'], (_req, res) => {
    const storageCfg = loadCanonicalStorageConfig();
    res.status(200).json({
      status: 'ok',
      storageMode: storageCfg.storageMode,
      canonicalSchema: storageCfg.isCanonical ? storageCfg.schema : null,
      timestamp: new Date().toISOString(),
    });
  });

  // Canonical PostgreSQL (inventory.*) HTTP surface when STORAGE_MODE=canonical
  app.use('/api/v1/canonical', apiLimiter, createCanonicalRouter());

  // Shopify Webhook Endpoint (verifies HMAC and dispatches corresponding use cases)
  app.post('/webhooks/shopify', webhookLimiter, express.raw({ type: 'application/json', limit: '2mb' }), shopifyWebhookHandler);

  // Mount Apollo express middleware
  // Security fix: Securely parse allowed origins from environment variable to prevent overly permissive CORS
  const allowedOrigins = getCorsAllowedOrigins();
  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false,
    })
  );
  app.use(
    /^\/graphql/, // Apply traceMiddleware early for all graphql traffic
    traceMiddleware
  );
  app.use(
    '/graphql',
    // Apply parsed allowed origins to securely restrict CORS
    cors<cors.CorsRequest>({
      origin: allowedOrigins
    }),
    /* security: rate limiter must follow cors */ apiLimiter,
    bodyParser.json({ limit: '2mb' }),
    // Verifies the bearer token once: 401 for a tenantless token, otherwise binds
    // the tenant's Prisma client for the request and exposes the auth payload.
    tenantAuthMiddleware(JWT_SECRET as string),
    expressMiddleware(server, {
      context: async ({ req }: { req: express.Request }) => {
        const auth = getRequestAuth<AuthTokenPayload>(req);
        const db = prismaContext.getStore() || globalPrisma;
        return {
          auth,
          prisma: db,
          loaders: createDataLoaders(db),
          canonicalStorage: getCanonicalRuntime(),
        };
      },
    })
  );
}

export async function createExpressApolloApp(): Promise<express.Express> {
  const app = express();
  const schema = makeExecutableSchema({
    typeDefs: [typeDefs, crdtTypeDefs, autonomousTypeDefs, reportTypeDefs],
    resolvers: [resolvers, crdtResolvers, autonomousResolvers, reportResolvers],
  });
  const server = await setupApolloServer(schema, null, null);
  applyExpressMiddleware(app, server);
  return app;
}

async function startApolloServer() {
  const storageCfg = loadCanonicalStorageConfig();
  const skipMigrations =
    process.env.SKIP_STARTUP_MIGRATIONS === 'true' ||
    Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME) ||
    process.env.SERVERLESS === 'true';
  if (storageCfg.isCanonical || skipMigrations) {
    console.log(`[Startup] Storage mode: ${storageCfg.storageMode} (skipping legacy DDL)`);
  } else if (MULTI_TENANT_MODE === 'database') {
    console.log('[Startup] Multi-tenant mode: DATABASE (isolated databases per tenant)');
    try {
      // Ensure the tenant_registry table exists in the control database
      await globalPrisma.$executeRaw`
        CREATE TABLE IF NOT EXISTS tenant_registry (
          tenant_id        TEXT PRIMARY KEY,
          db_host          TEXT NOT NULL,
          db_port          INTEGER NOT NULL,
          db_name          TEXT NOT NULL,
          db_user          TEXT NOT NULL,
          db_password      TEXT NOT NULL,
          status           TEXT NOT NULL DEFAULT 'PROVISIONING',
          provisioned_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          migrated_version TEXT NOT NULL DEFAULT '0'
        );
      `;

      // Warm the connection pool for active tenants
      const pool = getTenantConnectionPool();
      await pool.warmPool();
      const stats = pool.getStats();
      console.log(`[Startup] Tenant connection pool warmed: ${stats.size} active database connections.`);
    } catch (err: any) {
      console.error('[Startup] Tenant provisioning initialization warning:', err.message);
    }
  } else {
    console.log('[Startup] Multi-tenant mode: SHARED (RLS policies)');
    // Set up Row-Level Security policies on startup
    try {
      await enableRowLevelSecurity(globalPrisma);
    } catch (err: any) {
      console.log("Database/RLS setup warning:", err.message);
    }
  }

  const app = express();
  const httpServer = createServer(app);

  const schema = makeExecutableSchema({
    typeDefs: [typeDefs, crdtTypeDefs, autonomousTypeDefs, reportTypeDefs],
    resolvers: [resolvers, crdtResolvers, autonomousResolvers, reportResolvers],
  });

  const serverCleanup = setupWebSocketServer(httpServer, schema);

  const server = await setupApolloServer(schema, httpServer, serverCleanup);

  applyExpressMiddleware(app, server);

  const PORT = Number(process.env.PORT || 4000);
  httpServer.listen(PORT, () => {
    console.log(`🚀 Server ready at http://localhost:${PORT}/graphql`);
    console.log(`🚀 Subscriptions ready at ws://localhost:${PORT}/graphql`);

    if (process.env.NODE_ENV !== 'test' && process.env.DISABLE_WORKERS !== 'true' && !storageCfg.isCanonical) {
      WebhookWorker.start();
      OutboxWorker.start();
      AuditWorker.start();
      WebhookDeliveryWorker.start();
    }
  });
}

if (
  process.env.NODE_ENV !== 'test' &&
  !process.env.AWS_LAMBDA_FUNCTION_NAME &&
  process.env.SERVERLESS !== 'true'
) {
  startApolloServer().catch(err => {
    console.error("Failed to start server:", err);
  });
}

// Graceful shutdown — clean up tenant connection pool
process.on('SIGTERM', async () => {
  console.log('[Shutdown] SIGTERM received, cleaning up...');
  await closeCanonicalRuntime();
  if (MULTI_TENANT_MODE === 'database') {
    await getTenantConnectionPool().shutdown();
  }
  process.exit(0);
});

process.on('SIGINT', async () => {
  console.log('[Shutdown] SIGINT received, cleaning up...');
  await closeCanonicalRuntime();
  if (MULTI_TENANT_MODE === 'database') {
    await getTenantConnectionPool().shutdown();
  }
  process.exit(0);
});
