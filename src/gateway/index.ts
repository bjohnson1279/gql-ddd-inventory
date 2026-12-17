import { ApolloServer } from '@apollo/server';
import { startStandaloneServer } from '@apollo/server/standalone';
import { type ApolloGateway, IntrospectAndCompose, RemoteGraphQLDataSource } from '@apollo/gateway';
import { expressMiddleware } from '@as-integrations/express5';
import { createServer } from 'http';
import express from 'express';
import cors from 'cors';
import bodyParser from 'body-parser';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { getCorsAllowedOrigins } from '../infrastructure/http/corsConfig';
import { depthLimitRule, complexityLimitRule } from '../infrastructure/graphql/guardrails';
import { createApolloGateway } from './createApolloGateway';

// Gateway routes requests to subgraphs and propagates Authorization header
class AuthenticatedDataSource extends RemoteGraphQLDataSource {
  willSendRequest({ request, context }: any) {
    if (context.authHeader) {
      request.http.headers.set('Authorization', context.authHeader);
    }
  }
}

async function startGateway() {
  const allowedOrigins = getCorsAllowedOrigins();

  const subgraphs = [
    { name: 'inventory', url: process.env.INVENTORY_SUBGRAPH_URL || 'http://localhost:4001/graphql' },
    { name: 'catalog', url: process.env.CATALOG_SUBGRAPH_URL || 'http://localhost:4002/graphql' },
    { name: 'accounting', url: process.env.ACCOUNTING_SUBGRAPH_URL || 'http://localhost:4003/graphql' },
  ];

  let gateway: ApolloGateway | null = null;
  let retries = 10;

  while (retries > 0) {
    try {
      console.log(`[Gateway] Composition attempt... (${retries} retries left)`);
      gateway = createApolloGateway({
        supergraphSdl: new IntrospectAndCompose({
          subgraphs,
        }),
        buildService({ url }) {
          return new AuthenticatedDataSource({ url });
        },
      });

      // Simple test schema composition to trigger introspect
      await gateway.load();
      console.log('[Gateway] Schema composition succeeded!');
      break;
    } catch (err: any) {
      console.error('[Gateway] Introspection composition failed, retrying in 5 seconds...', err.message);
      retries--;
      if (retries === 0) {
        console.error('[Gateway] Fatal: Subgraphs did not start up in time. Exiting.');
        process.exit(1);
      }
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }

  const app = express();
  const httpServer = createServer(app);

  const server = new ApolloServer({
    gateway: gateway!,
    validationRules: [depthLimitRule(5), complexityLimitRule(100)],
    formatError: (formattedError: any) => {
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
  });

  await server.start();

  if (process.env.NODE_ENV === 'production') {
    app.set('trust proxy', 1);
  }

  app.use(
    helmet({
      crossOriginEmbedderPolicy: false,
      contentSecurityPolicy: process.env.NODE_ENV === 'production' ? undefined : false,
    })
  );

  const apiLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    limit: 1000, // Limit each IP to 1000 requests per window
    standardHeaders: 'draft-7', // draft-6: RateLimit-* headers; draft-7: combined RateLimit header
    legacyHeaders: false, // Disable the X-RateLimit-* headers.
    message: 'Too many requests from this IP, please try again after 15 minutes'
  });

  app.use(
    '/graphql',
    cors<cors.CorsRequest>({
      origin: allowedOrigins,
    }),
    apiLimiter,
    bodyParser.json({ limit: '2mb' }),
    expressMiddleware(server, {
      context: async ({ req }) => {
        return {
          authHeader: req.headers.authorization || req.headers.Authorization || '',
        };
      },
    })
  );

  const PORT = parseInt(process.env.PORT || '4000', 10);
  httpServer.listen(PORT, () => {
    console.log(`🚀 Gateway ready at http://localhost:${PORT}/graphql`);
  });
}

startGateway().catch(console.error);
