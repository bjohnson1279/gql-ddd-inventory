import { createFederatedGateway } from '../src/gateway';

describe('Federated Gateway Security Guardrails', () => {
  it('should create an ApolloServer instance with depth and complexity validation rules and formatError', () => {
    const server = createFederatedGateway([]);
    expect(server).toBeDefined();
    const internals = (server as any).internals;
    expect(internals.validationRules).toBeDefined();
    expect(internals.validationRules.length).toBe(2);
    expect(typeof internals.formatError).toBe('function');
  });

  it('restores the caller’s telemetry setting after constructing the gateway', () => {
    const env = jest.replaceProperty(process, 'env', { ...process.env, APOLLO_TELEMETRY_DISABLED: 'false' });
    try {
      expect(createFederatedGateway([])).toBeDefined();
      expect(process.env.APOLLO_TELEMETRY_DISABLED).toBe('false');
    } finally {
      env.restore();
    }
  });
});
