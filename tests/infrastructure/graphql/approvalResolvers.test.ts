import { resolvers } from '../../../src/infrastructure/graphql/resolvers';
import { ManageApprovalWorkflowsUseCase } from '../../../src/application/useCases/ManageApprovalWorkflows';

jest.mock('../../../src/application/useCases/ManageApprovalWorkflows');

describe('Approval Resolvers', () => {
  const mockContext = {
    auth: {
      tenantId: 't-1',
      actorId: 'admin-1',
      role: 'admin',
      permissions: ['approval:configure', 'approval:approve']
    },
    prisma: {} as any
  };

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Mutation.createApprovalWorkflow', () => {
    it('should create an approval workflow', async () => {
      const mockWorkflow = { id: 'w-1', name: 'Test Workflow', triggerEvent: 'PO_CREATED', isActive: true, config: { steps: [{ name: 'Step 1' }] } };
      (ManageApprovalWorkflowsUseCase.prototype.createWorkflow as jest.Mock).mockResolvedValue(mockWorkflow);

      const result = await (resolvers.Mutation as any).createApprovalWorkflow(
        null,
        { tenantId: 't-1', name: 'Test Workflow', triggerEvent: 'PO_CREATED', config: { steps: [{ name: 'Step 1' }] } },
        mockContext
      );

      expect(ManageApprovalWorkflowsUseCase.prototype.createWorkflow).toHaveBeenCalledWith('t-1', 'Test Workflow', 'PO_CREATED', { steps: [{ name: 'Step 1' }] });
      // The schema declares Boolean!, so the resolver reports success rather than the record.
      expect(result).toBe(true);
    });

    it('should throw forbidden if no permissions', async () => {
      const forbiddenContext = {
        auth: { tenantId: 't-1', actorId: 'user-1', role: 'viewer', permissions: [] },
        prisma: {} as any
      };

      await expect((resolvers.Mutation as any).createApprovalWorkflow(
        null,
        { tenantId: 't-1', name: 'Test Workflow', triggerEvent: 'PO_CREATED', config: { steps: [{ name: 'Step 1' }] } },
        forbiddenContext
      )).rejects.toThrow(/Forbidden/);
    });
  });

  describe('Mutation.submitApprovalDecision', () => {
    it('should submit an approval decision and return the result', async () => {
      const mockResult = { status: 'APPROVED', referenceType: 'PurchaseOrder', referenceId: 'po-1' };
      (ManageApprovalWorkflowsUseCase.prototype.submitDecision as jest.Mock).mockResolvedValue(mockResult);
      (ManageApprovalWorkflowsUseCase.prototype.getApprovalRequest as jest.Mock).mockResolvedValue({ id: 'r-1', tenantId: 't-1' });

      const pubsub = require('../../../src/infrastructure/graphql/pubsub').pubsub;
      jest.spyOn(pubsub, 'publish').mockImplementation(() => {});

      const result = await (resolvers.Mutation as any).submitApprovalDecision(
        null,
        { requestId: 'r-1', decision: 'APPROVED', notes: 'Looks good' },
        mockContext
      );

      expect(ManageApprovalWorkflowsUseCase.prototype.submitDecision).toHaveBeenCalledWith('r-1', 'admin-1', 'APPROVED', 'Looks good');
      expect(pubsub.publish).toHaveBeenCalledWith('PO_APPROVED', { referenceId: 'po-1' });
      expect(result).toEqual(mockResult);
    });

    it("refuses a request that belongs to another tenant", async () => {
      (ManageApprovalWorkflowsUseCase.prototype.getApprovalRequest as jest.Mock).mockResolvedValue({ id: 'r-1', tenantId: 't-2' });

      await expect((resolvers.Mutation as any).submitApprovalDecision(
        null,
        { requestId: 'r-1', decision: 'APPROVED' },
        mockContext
      )).rejects.toThrow(/not found/);
      expect(ManageApprovalWorkflowsUseCase.prototype.submitDecision).not.toHaveBeenCalled();
    });

    it('should throw forbidden if no permissions', async () => {
      const forbiddenContext = {
        auth: { tenantId: 't-1', actorId: 'user-1', role: 'viewer', permissions: [] },
        prisma: {} as any
      };

      await expect((resolvers.Mutation as any).submitApprovalDecision(
        null,
        { requestId: 'r-1', decision: 'APPROVED', notes: 'Looks good' },
        forbiddenContext
      )).rejects.toThrow(/Forbidden/);
    });
  });
});

describe('Mutation.submitApprovalDecision with STORAGE_MODE=canonical', () => {
  const prev = process.env.STORAGE_MODE;
  beforeEach(() => { process.env.STORAGE_MODE = 'canonical'; });
  afterEach(() => {
    if (prev === undefined) delete process.env.STORAGE_MODE; else process.env.STORAGE_MODE = prev;
  });

  const contextFor = (auth: any, decide: jest.Mock) => ({ auth, canonicalStorage: { approvals: { decide } } as any });

  it('passes the token role and roles claim to the repository, never a role from the arguments', async () => {
    const decide = jest.fn().mockResolvedValue({ id: 'ar-1', status: 'PENDING', referenceType: 'PurchaseOrder' });
    const auth = { tenantId: 't-1', actorId: 'u-mgr', role: 'warehouse_manager', roles: ['FINANCE'], permissions: ['approval:approve'] };
    await (resolvers.Mutation as any).submitApprovalDecision(null, { requestId: 'ar-1', decision: 'APPROVED' }, contextFor(auth, decide));
    expect(decide).toHaveBeenCalledWith(expect.objectContaining({
      tenantId: 't-1', requestId: 'ar-1', deciderId: 'u-mgr', deciderRoles: ['warehouse_manager', 'FINANCE'],
    }));
  });

  it('maps a decider without the step role to FORBIDDEN with http status 403', async () => {
    const { ApprovalForbiddenError } = require('../../../src/infrastructure/canonical/CanonicalApprovalRepository');
    const decide = jest.fn().mockRejectedValue(new ApprovalForbiddenError('Step 1 of this approval request can only be decided by: MANAGER'));
    const auth = { tenantId: 't-1', actorId: 'u-clerk', role: 'clerk', permissions: ['approval:approve'] };
    const err = await (resolvers.Mutation as any)
      .submitApprovalDecision(null, { requestId: 'ar-1', decision: 'APPROVED' }, contextFor(auth, decide))
      .catch((e: any) => e);
    expect(err.extensions).toEqual({ code: 'FORBIDDEN', http: { status: 403 } });
    expect(decide.mock.calls[0][0].deciderRoles).toEqual(['clerk']);
  });
});
