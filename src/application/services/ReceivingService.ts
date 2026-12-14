import { validateOutboundUrl } from '../../utils/urlValidator';
import { InboundScan, Dimensions } from '../../domain/receiving/InboundScan';
import crypto from 'crypto';

export class ReceivingService {
  /**
   * Sends an image to the Python CV gateway and stores the resulting scan.
   */
  async analyzeInboundImage(
    tenantId: string,
    base64Image: string,
    purchaseOrderId?: string
  ): Promise<InboundScan> {
    const aiHost = process.env.AI_SIDECAR_HOST || 'http://ai-sidecar:8000';
    validateOutboundUrl(`${aiHost}/cv/analyze-inbound`);
    
    // Call the Python Sidecar
    const response = await fetch(`${aiHost}/cv/analyze-inbound`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        image_base64: base64Image,
        po_id: purchaseOrderId || null
      }),
      signal: AbortSignal.timeout(10000)
    });

    if (!response.ok) {
      throw new Error(`AI Sidecar error: ${response.statusText}`);
    }

    const data = await response.json();
    
    // In a real application, we would persist this via an InboundScanRepository using Prisma.
    // For now, we simulate creation and return the domain entity.
    const id = `scan-${crypto.randomBytes(4).toString('hex')}`;
    
    const scan = new InboundScan(
      id,
      tenantId,
      purchaseOrderId || null,
      's3://mock-bucket/inbound/' + id + '.jpg',
      new Dimensions(data.dimensions.length, data.dimensions.width, data.dimensions.height),
      data.anomaly_score,
      data.has_damage,
      'PENDING',
      data.ocr_text
    );
    
    // Mock save to DB...
    return scan;
  }

  async approveInboundScan(tenantId: string, scanId: string): Promise<InboundScan> {
    if (!tenantId) {
      throw new Error('Tenant is required to approve an inbound scan.');
    }
    // Mock fetch from DB, scoped to the caller's tenant (never a default tenant).
    const scan = new InboundScan(
      scanId,
      tenantId,
      null,
      's3://mock-bucket/inbound/' + scanId + '.jpg',
      new Dimensions(10, 10, 10),
      0.1,
      false,
      'PENDING'
    );

    scan.approve();
    // Mock save to DB...
    return scan;
  }
}
