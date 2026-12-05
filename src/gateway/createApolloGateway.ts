import { ApolloGateway, type GatewayConfig } from '@apollo/gateway';

export function createApolloGateway(config: GatewayConfig): ApolloGateway {
  // Apollo's optional usage exporter requires OpenTelemetry 1.x internals.
  // Keep that exporter inactive while the gateway uses patched core 2.x.
  const previous = process.env.APOLLO_TELEMETRY_DISABLED;
  process.env.APOLLO_TELEMETRY_DISABLED = 'true';
  try {
    return new ApolloGateway(config);
  } finally {
    if (previous === undefined) {
      delete process.env.APOLLO_TELEMETRY_DISABLED;
    } else {
      process.env.APOLLO_TELEMETRY_DISABLED = previous;
    }
  }
}
