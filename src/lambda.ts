import serverlessExpress from '@codegenie/serverless-express';
import { createExpressApolloApp } from './index';

let cachedHandler: ReturnType<typeof serverlessExpress> | null = null;
let initPromise: Promise<ReturnType<typeof serverlessExpress>> | null = null;

async function getHandler() {
  if (cachedHandler) {
    return cachedHandler;
  }
  if (!initPromise) {
    initPromise = (async () => {
      process.env.SERVERLESS = 'true';
      process.env.DISABLE_WORKERS = 'true';
      process.env.DISABLE_WEBSOCKETS = 'true';
      process.env.SKIP_STARTUP_MIGRATIONS = 'true';
      const app = await createExpressApolloApp();
      cachedHandler = serverlessExpress({ app });
      return cachedHandler;
    })();
  }
  return initPromise;
}

export const handler = async (event: any, context: any, callback?: any) => {
  const lambdaHandler = await getHandler();
  return lambdaHandler(event, context, callback);
};
