import { requireJwtSecret } from '../../../src/infrastructure/auth/jwtSecret';
import { encryptString } from '../../../src/infrastructure/utils/security';

describe('keys have no default', () => {
  const original = { ...process.env };
  afterEach(() => {
    process.env = { ...original };
  });

  it.each(['development', 'test', 'production', undefined])('needs JWT_SECRET when NODE_ENV is %s', (env) => {
    if (env === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = env;
    for (const missing of [undefined, '', '   ']) {
      if (missing === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = missing;
      expect(() => requireJwtSecret()).toThrow('JWT_SECRET environment variable is not set');
    }
  });

  it('returns the configured key', () => {
    process.env.JWT_SECRET = 'configured';
    expect(requireJwtSecret()).toBe('configured');
  });

  it('does not encrypt with a built-in key', () => {
    delete process.env.JWT_SECRET;
    delete process.env.TENANT_ENCRYPTION_KEY;
    expect(() => encryptString('value')).toThrow('TENANT_ENCRYPTION_KEY or JWT_SECRET must be set');
  });
});
