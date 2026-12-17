export const typeDefs = `#graphql
  scalar JSON

  enum TrackingMode {
    quantity
    serial
    lot
  }

  enum UomCategory {
    discrete
    weight
    volume
  }

  enum RMAStatus {
    REQUESTED
    AUTHORIZED
    RECEIVED
    COMPLETED
    REJECTED
  }

  enum RMADisposition {
    RESTOCK
    SCRAP
    QUARANTINE
  }

  enum RMAItemStatus {
    PENDING
    RECEIVED
    REJECTED
  }

  enum QuarantineStatus {
    QUARANTINED
    RESTOCKED
    SCRAPPED
    RTV
  }

  type RmaItem {
    id: ID!
    variantId: ID!
    quantity: Int!
    receivedQuantity: Int!
    unitCostCents: Int!
    status: RMAItemStatus!
    disposition: RMADisposition
  }

  type Rma {
    id: ID!
    rmaNumber: String!
    tenantId: ID!
    customerId: String!
    locationId: ID!
    status: RMAStatus!
    items: [RmaItem!]!
    createdAt: String!
    updatedAt: String!
  }

  type QuarantineItem {
    id: ID!
    variantId: ID!
    quantity: Int!
    reason: String!
    status: QuarantineStatus!
    locationId: ID!
    tenantId: ID!
    createdAt: String!
    resolvedAt: String
  }

  enum AccountingMethod {
    cash
    accrual
  }

  enum CostingMethod {
    fifo
    lifo
    weighted_average_cost
    specific_identification
    fefo
  }

  enum DebitCredit {
    debit
    credit
  }

  type TenantAccountingConfig {
    tenantId: ID!
    accountingMethod: AccountingMethod!
    costingMethod: CostingMethod!
  }

  type StockValuationLineItem {
    sku: String!
    variantId: ID!
    locationId: String!
    quantityOnHand: Int!
    unitCostCents: Int!
    totalValueCents: Int!
    costingMethod: String!
  }

  type StockValuationReport {
    tenantId: ID!
    locationId: String
    method: CostingMethod!
    generatedAt: String!
    totalValueCents: Int!
    lineItems: [StockValuationLineItem!]!
  }

  type SerialStatusCount {
    status: String!
    count: Int!
  }

  type OutboxStats {
    pending: Int!
    processing: Int!
    processed: Int!
    failed: Int!
    total: Int!
  }

  type OutboxEvent {
    id: ID!
    eventType: String!
    payload: String!
    status: String!
    attempts: Int!
    lastError: String
    createdAt: String!
    processedAt: String
    nextAttemptAt: String!
  }

  type WebhookSubscription {
    id: ID!
    tenantId: String!
    targetUrl: String!
    secret: String!
    eventTypes: [String!]!
    isActive: Boolean!
    createdAt: String!
  }

  type WebhookDelivery {
    id: ID!
    tenantId: String!
    subscriptionId: String!
    eventType: String!
    payload: String!
    status: String!
    attempts: Int!
    lastError: String
    nextAttemptAt: String!
    processedAt: String
    createdAt: String!
  }

  enum StockOnboardingStatus {
    draft
    submitted
  }

  enum BarcodeSymbology {
    upc_a
    upc_e
    ean_13
    ean_8
    code_128
    qr
    itf_14
    gs1_128
  }

  enum BarcodeSource {
    supplier
    internal
    gs1
  }

  enum ScanContext {
    pos
    receiving
    cycle_count
    transfer_out
    transfer_in
  }

  type VariantAttribute {
    name: String!
    value: String!
  }

  input AttributeInput {
    name: String!
    value: String!
  }

  type Lot {
    lotNumber: String!
    expirationDate: String!
  }

  type InventoryCostLayer {
    id: ID!
    variantId: ID!
    initialQuantity: Int!
    consumedQuantity: Int!
    unitCostCents: Int!
    receivedAt: String!
    serialNumber: String
    lot: Lot
  }

  type FefoPickSuggestion {
    locationId: ID!
    lotNumber: String!
    expirationDate: String!
    quantity: Int!
  }

  type ContaminatedDispatch {
    ledgerEntryId: ID!
    locationId: ID!
    quantity: Int!
    referenceId: String
    occurredAt: String!
    actorId: String!
  }

  type ExternalMapping {
    id: ID!
    tenantId: ID!
    integrationId: ID!
    entityType: String!
    internalId: String!
    externalId: String!
    externalSecondaryId: String
  }

  type ProductVariant {
    id: ID!
    sku: String!
    trackingMode: TrackingMode!
    costingMethod: String!
    attributes: [VariantAttribute!]!
    costLayers: [InventoryCostLayer!]!
    externalMappings: [ExternalMapping!]!
  }

  type Product {
    id: ID!
    name: String!
    variants: [ProductVariant!]!
  }

  input KitComponentInput {
    variantId: ID!
    quantity: Int!
  }

  type KitComponent {
    variantId: ID!
    quantity: Int!
  }

  type Kit {
    id: ID!
    sku: String!
    name: String!
    components: [KitComponent!]!
  }

  type StatusTransition {
    from: String!
    to: String!
    reason: String!
    actor: String!
    occurredAt: String!
    referenceId: String
  }

  type SerializedItem {
    id: ID!
    variantId: ID!
    serialNumber: String!
    tenantId: ID!
    locationId: ID!
    status: String!
    history: [StatusTransition!]!
  }

  type ShopifyConnection {
    id: ID!
    tenantId: ID!
    platform: String!
    storeDomain: String!
    isActive: Boolean!
  }

  type AmazonConnection {
    id: ID!
    tenantId: ID!
    platform: String!
    sellerId: String!
    marketplaceId: String!
    isActive: Boolean!
  }

  type WooCommerceConnection {
    id: ID!
    tenantId: ID!
    platform: String!
    storeUrl: String!
    isActive: Boolean!
  }

  type InventoryItem {
    id: ID!
    sku: String!
    locationId: String!
    quantity: Int!
    allocated: Int!
    inTransit: Int!
    available: Int!
    version: Int!
  }

  type UnitOfMeasure {
    name: String!
    abbreviation: String!
    category: UomCategory!
  }

  input UnitInput {
    name: String!
    abbreviation: String!
    category: UomCategory!
  }

  input ConnectShopifyInput {
    shopName: String!
    accessToken: String!
  }

  input ConnectAmazonInput {
    sellerId: String!
    mwsAuthToken: String!
    marketplaceId: String!
  }

  input ConnectWooCommerceInput {
    storeUrl: String!
    consumerKey: String!
    consumerSecret: String!
  }

  type ConversionRule {
    id: ID!
    unit: UnitOfMeasure!
    factorToBase: Float!
    label: String
  }

  input ConversionRuleInput {
    unit: UnitInput!
    factorToBase: Float!
    label: String
  }

  type ProductUomConfiguration {
    sku: String!
    baseUnit: UnitOfMeasure!
    purchaseUnit: UnitOfMeasure!
    saleUnit: UnitOfMeasure!
    conversionRules: [ConversionRule!]!
  }

  type Account {
    code: String!
  }

  type JournalLine {
    accountCode: String!
    account: Account!
    amountCents: Int!
    type: DebitCredit!
    memo: String
  }

  input JournalLineInput {
    accountCode: String!
    amountCents: Int!
    type: DebitCredit!
    memo: String
  }

  type JournalEntry {
    id: ID!
    tenantId: ID!
    date: String!
    description: String!
    method: AccountingMethod!
    referenceId: String
    lines: [JournalLine!]!
  }

  type Barcode {
    value: String!
    symbology: BarcodeSymbology!
  }

  type BarcodeAssignment {
    id: ID!
    sku: String!
    barcode: Barcode!
    source: BarcodeSource!
    isPrimary: Boolean!
    assignedAt: String!
  }

  type VariantBarcodeSet {
    sku: String!
    assignments: [BarcodeAssignment!]!
  }

  input AssignBarcodeInput {
    sku: String!
    barcodeValue: String!
    symbology: BarcodeSymbology!
    source: BarcodeSource!
    makePrimary: Boolean
  }

  input RevokeBarcodeInput {
    sku: String!
    assignmentId: ID!
  }

  input ScanPayloadInput {
    locationId: String
    amount: Int
    actualQuantity: Int
  }

  type StockOnboardingItem {
    variantId: ID!
    quantity: Int!
    unitCostCents: Int!
  }

  type StockOnboarding {
    id: ID!
    tenantId: ID!
    locationId: ID!
    status: StockOnboardingStatus!
    asOfDate: String!
    items: [StockOnboardingItem!]!
  }

  input CreateStockOnboardingInput {
    id: ID!
    tenantId: ID!
    locationId: ID!
    asOfDate: String!
  }

  input SaveStockOnboardingItemsInput {
    id: ID!
    items: [OpeningBalanceItemInput!]!
  }

  type WarehouseLocation {
    id: ID!
    warehouseId: String!
    zone: String!
    aisle: String!
    rack: String!
    shelf: String!
    bin: String!
    maxWeightGrams: Int!
    maxVolumeCubicMeters: Float!
  }

  input CreateWarehouseLocationInput {
    id: ID!
    warehouseId: String!
    zone: String!
    aisle: String!
    rack: String!
    shelf: String!
    bin: String!
    maxWeightGrams: Int!
    maxVolumeCubicMeters: Float!
  }

  enum StockTransferStatus {
    draft
    dispatched
    received
    cancelled
  }

  type StockTransferItem {
    variantId: ID!
    quantity: Int!
  }

  type StockTransfer {
    id: ID!
    tenantId: ID!
    sourceLocationId: String!
    destinationLocationId: String!
    status: StockTransferStatus!
    items: [StockTransferItem!]!
    referenceId: String
    dispatchedAt: String
    receivedAt: String
    createdAt: String!
  }

  input StockTransferItemInput {
    variantId: ID!
    quantity: Int!
  }

  input CreateStockTransferInput {
    tenantId: ID!
    sourceLocationId: String!
    destinationLocationId: String!
    items: [StockTransferItemInput!]!
    referenceId: String
  }

  enum ReplenishmentType {
    SUPPLIER
    TRANSFER
  }

  enum PurchaseOrderStatus {
    DRAFT
    ORDERED
    RECEIVED
    CANCELLED
  }

  type ReplenishmentRule {
    id: ID!
    tenantId: ID!
    sku: String!
    locationId: String!
    reorderPoint: Int!
    reorderQuantity: Int!
    safetyStock: Int!
    leadTimeDays: Int!
    replenishmentType: ReplenishmentType!
    sourceLocationId: String
    supplierId: String
    isActive: Boolean!
    dynamicRopEnabled: Boolean!
  }

  type PurchaseOrderItem {
    variantId: ID!
    quantity: Int!
  }

  type PurchaseOrder {
    id: ID!
    tenantId: ID!
    supplierId: String!
    destinationLocationId: String!
    status: PurchaseOrderStatus!
    items: [PurchaseOrderItem!]!
    createdAt: String!
    updatedAt: String!
  }

  input CreateReplenishmentRuleInput {
    tenantId: ID!
    sku: String!
    locationId: String!
    reorderPoint: Int!
    reorderQuantity: Int!
    safetyStock: Int!
    leadTimeDays: Int!
    replenishmentType: ReplenishmentType!
    sourceLocationId: String
    supplierId: String
    dynamicRopEnabled: Boolean
  }

  input PurchaseOrderItemInput {
    variantId: ID!
    quantity: Int!
  }

  input CreatePurchaseOrderInput {
    tenantId: ID!
    supplierId: String!
    destinationLocationId: String!
    items: [PurchaseOrderItemInput!]!
  }

  type PutawayRecommendation {
    locationId: ID!
    quantity: Int!
    remainingWeightGrams: Int!
    remainingVolumeCubicMeters: Float!
  }

  type PickRouteItem {
    sku: String!
    locationId: ID!
    quantity: Int!
    warehouseId: String!
    zone: String!
    aisle: String!
    rack: String!
    shelf: String!
    bin: String!
  }

  type PickRoute {
    warehouseId: String!
    items: [PickRouteItem!]!
  }

  input PutawayInput {
    sku: String!
    quantity: Int!
  }

  input PickItemInput {
    sku: String!
    quantity: Int!
    locationId: ID!
  }

  type Notification {
    id: ID!
    tenantId: ID!
    title: String!
    message: String!
    type: String!
    isRead: Boolean!
    createdAt: String!
  }

  type Query {
    approvalWorkflows(tenantId: ID): JSON
    pendingApprovalRequests(tenantId: ID): JSON
    approvalRequest(id: ID!, tenantId: ID): JSON
    roles(tenantId: ID!): [Role!]!
    permissions: [Permission!]!
    userEffectivePermissions(userId: ID!): [Permission!]!
    inventoryItems: [InventoryItem!]!
    inventoryItemBySku(sku: String!): [InventoryItem!]!
    inventoryItemBySkuAndLocation(sku: String!, locationId: String!): InventoryItem
    product(id: ID!): Product
    products: [Product!]!
    serializedItemBySerial(serialNumber: String!, tenantId: ID!): SerializedItem
    serializedItemsByVariant(variantId: ID!, tenantId: ID!): [SerializedItem!]!
    serializedItemStatusCounts(variantId: ID!): [SerialStatusCount!]!
    shopifyConnections(tenantId: ID!): [ShopifyConnection!]!
    amazonConnections(tenantId: ID!): [AmazonConnection!]!
    wooCommerceConnections(tenantId: ID!): [WooCommerceConnection!]!

    productUomConfiguration(sku: String!): ProductUomConfiguration
    productUomConfigurationById(id: ID!): ProductUomConfiguration
    journalEntries(tenantId: ID!): [JournalEntry!]!
    barcodeSet(sku: String!): VariantBarcodeSet
    allBarcodes: [BarcodeAssignment!]!
    lookupBarcode(barcodeValue: String!): String
    stockOnboarding(id: ID!): StockOnboarding
    stockOnboardings(tenantId: ID!): [StockOnboarding!]!
    warehouseLocation(id: ID!): WarehouseLocation
    warehouseLocations: [WarehouseLocation!]!
    historicalStockLevel(sku: String!, locationId: String!, timestamp: String!): Int!
    stockTransfer(id: ID!): StockTransfer
    stockTransfers(tenantId: ID!): [StockTransfer!]!
    replenishmentRules(tenantId: ID!): [ReplenishmentRule!]!
    purchaseOrder(id: ID!): PurchaseOrder
    purchaseOrders(tenantId: ID!): [PurchaseOrder!]!
    stockVelocityReport(variantId: ID!): [StockVelocityBucket!]!

    suggestPutawayLocations(input: PutawayInput!): [PutawayRecommendation!]!
    optimizePickingRoute(tenantId: ID!, items: [PickItemInput!]!): [PickRoute!]!

    suggestFefoPicking(sku: String!, quantity: Int!): [FefoPickSuggestion!]!
    traceProductRecall(lotNumber: String!): [ContaminatedDispatch!]!
    users(tenantId: ID!): [UserDTO!]!
    rma(id: ID!): Rma
    rmas(tenantId: ID!): [Rma!]!
    quarantineItem(id: ID!): QuarantineItem
    quarantineItems(tenantId: ID!): [QuarantineItem!]!
    notifications(tenantId: ID!): [Notification!]!
    generateDemandForecast(sku: String!, locationId: String!, forecastDays: Int, trendMultiplier: Float): DemandForecast!
    demandPlanningReport(locationId: String!): [DemandPlanningReportItem!]!
    shippingRates(sku: String!, quantity: Int!, destinationAddress: String!): [CarrierRate!]!
    routeOrder(sku: String!, quantity: Int!, destinationAddress: String!, strategyName: String): FulfillmentPlan!
    shipments: [Shipment!]!

    # G2 — Tenant accounting configuration
    tenantAccountingConfig(tenantId: ID!): TenantAccountingConfig!

    # G3 — Stock valuation report (FIFO / LIFO / WAC)
    stockValuationReport(tenantId: ID!, locationId: String, method: CostingMethod): StockValuationReport!

    # G5 — Outbox management
    outboxStats: OutboxStats!
    deadLetterEvents(limit: Int): [OutboxEvent!]!
    webhookSubscriptions: [WebhookSubscription!]!

    # Eventual Consistency Audit
    auditDiscrepancies(tenantId: ID!, status: String): [AuditDiscrepancy!]!

    # Enterprise Logistics Queries
    getSupplierOTIFScorecard(supplierId: String!): SupplierScorecard!
    queryCopilot(query: String!): CopilotQueryResult!
    getEsgEmissionsReport(tenantId: String!): EsgEmissionsReport!
    calculateShippingRates(input: JSON): [CarrierRate!]!

    # AI Anomaly & Rebalance Queries
    analyzeInventoryAnomalies(tenantId: String!, startDate: String, endDate: String): AnomalySummary!
    rebalanceMatrix(tenantId: String!): RebalanceMatrix!

    # Lot Batches & Traceability Queries
    getLotBatches(variantId: String): [LotBatch!]!
    getLotTraceability(lotNumber: String!, variantId: String!): LotTraceabilityReport!
  }

  type InventoryCountResult {
    sku: String!
    locationId: String!
    expected: Int!
    actual: Int!
    variance: Int!
  }

  input InventoryCountInput {
    sku: String!
    locationId: String!
    actualQuantity: Int!
  }

  input OpeningBalanceItemInput {
    variantId: ID!
    quantity: Int!
    unitCostCents: Int!
  }

  input SubmitOpeningBalanceInput {
    tenantId: ID!
    locationId: ID!
    asOfDate: String!
    actorId: ID!
    items: [OpeningBalanceItemInput!]!
  }

  input ConnectShopifyInput {
    id: ID!
    tenantId: ID!
    storeDomain: String!
    accessToken: String!
  }

  input SellKitInput {
    tenantId: ID!
    locationId: ID!
    kitId: ID!
    sku: String!
    name: String!
    quantity: Int!
    referenceId: String!
    actorId: ID!
    components: [KitComponentInput!]!
  }

  input AssembleKitInput {
    tenantId: ID!
    locationId: String!
    kitSku: String!
    quantity: Int!
    actorId: ID!
    referenceId: String!
  }

  input DisassembleKitInput {
    tenantId: ID!
    locationId: String!
    kitSku: String!
    quantity: Int!
    actorId: ID!
    referenceId: String!
  }

  input ReceiveSerializedInput {
    variantId: ID!
    serialNumber: String!
    tenantId: ID!
    locationId: ID!
    actorId: ID!
    purchaseOrderId: String!
    unitCostCents: Int!
  }

  input ConfigureUomInput {
    sku: String!
    baseUnit: UnitInput!
    purchaseUnit: UnitInput
    saleUnit: UnitInput
    conversionRules: [ConversionRuleInput!]!
  }

  input CreateJournalEntryInput {
    id: ID!
    tenantId: ID!
    date: String!
    description: String!
    method: AccountingMethod!
    referenceId: String
    lines: [JournalLineInput!]!
  }

  input CreateRmaItemInput {
    variantId: ID!
    quantity: Int!
    unitCostCents: Int!
  }

  input CreateRmaInput {
    rmaNumber: String!
    tenantId: ID!
    customerId: String!
    locationId: ID!
    items: [CreateRmaItemInput!]!
  }

  input ReceiveRmaItemInput {
    variantId: ID!
    quantityReceived: Int!
    disposition: RMADisposition!
    serialNumbers: [String!]
  }

  input ReceiveRmaInput {
    rmaId: ID!
    items: [ReceiveRmaItemInput!]!
  }

  input SellSerializedInput {
    serialNumber: String!
    tenantId: ID!
    saleId: String!
    actorId: ID!
  }

  input ReturnSerializedInput {
    serialNumber: String!
    tenantId: ID!
    referenceId: String!
    actorId: ID!
  }

  input RestockSerializedInput {
    serialNumber: String!
    tenantId: ID!
    locationId: ID!
    referenceId: String!
    actorId: ID!
  }

  input WriteOffSerializedInput {
    serialNumber: String!
    variantId: ID!
    tenantId: ID!
    reason: String!
    actorId: ID!
  }

  input SaveTenantAccountingConfigInput {
    tenantId: ID!
    accountingMethod: AccountingMethod!
    costingMethod: CostingMethod!
  }

  input AddUomConversionRuleInput {
    sku: String!
    unit: UnitInput!
    factorToBase: Float!
    label: String
  }

  input RemoveUomConversionRuleInput {
    sku: String!
    unitName: String!
  }

  input SetUomUnitsInput {
    sku: String!
    purchaseUnit: UnitInput
    saleUnit: UnitInput
  }

  input BarcodeScanInput {
    barcodeValue: String!
    context: String!
    scannedAmount: Float!
    locationId: String
    mutationId: String
    tenantId: ID
    actorId: ID
    actualQuantity: Float
  }

  type BarcodeScanResult {
    status: String!
    replayed: Boolean!
    matchedSku: String
    variantId: ID
    locationId: String
    quantityChange: Float
    quantity: String
    version: Int
    details: String
    occurredAt: String
    referenceId: String
  }

  type Mutation {
    createCustomRole(tenantId: ID!, name: String!, description: String!, permissionIds: [String!]!): Role!
    updateRolePermissions(roleId: ID!, permissionIds: [String!]!): Role!
    deleteCustomRole(roleId: ID!): Boolean!
    assignRolesToUser(userId: ID!, roleIds: [String!]!): Boolean!
    removeRolesFromUser(userId: ID!, roleIds: [String!]!): Boolean!
    createApprovalWorkflow(tenantId: ID!, name: String!, triggerEvent: String!, config: String!): Boolean!
    updateApprovalWorkflow(id: ID!, config: JSON!): JSON
    toggleApprovalWorkflow(id: ID!, isActive: Boolean!): Boolean!
    submitApprovalDecision(requestId: ID!, decision: String!, notes: String): JSON
    """
    STORAGE_MODE=canonical. Idempotent: a retry with the same idempotencyKey returns the original
    outcome with replayed true; the key reused for a different request fails with 422.
    """
    canonicalReceiveStock(variantId: ID!, locationId: ID!, quantity: Float!, idempotencyKey: String, expectedVersion: Int, reason: String, tenantId: ID): JSON!
    canonicalDispatchStock(variantId: ID!, locationId: ID!, quantity: Float!, idempotencyKey: String, expectedVersion: Int, reason: String, tenantId: ID): JSON!
    """
    STORAGE_MODE=canonical. A receiving or pos scan moves stock once per mutationId (idempotency key).
    """
    scanBarcode(input: BarcodeScanInput!): BarcodeScanResult!
    openApprovalRequest(triggerEvent: String!, referenceType: String!, referenceId: ID!, payload: JSON, tenantId: ID): JSON

    createRma(input: CreateRmaInput!): Rma!
    authorizeRma(id: ID!): Boolean!
    receiveRma(input: ReceiveRmaInput!): Boolean!
    resolveQuarantineItem(id: ID!, resolution: String!): Boolean!

    receiveStock(sku: String!, locationId: String!, amount: Int!, expectedVersion: Int, idempotencyKey: String): InventoryItem!
    dispatchStock(sku: String!, locationId: String!, amount: Int!, expectedVersion: Int, idempotencyKey: String): InventoryItem!
    allocateStock(sku: String!, locationId: String!, amount: Int!, expectedVersion: Int): InventoryItem!
    releaseAllocation(sku: String!, locationId: String!, amount: Int!, expectedVersion: Int): InventoryItem!
    fulfillAllocation(sku: String!, locationId: String!, amount: Int!, expectedVersion: Int): InventoryItem!
    createInTransit(sku: String!, locationId: String!, amount: Int!): InventoryItem!
    receiveInTransit(sku: String!, locationId: String!, amount: Int!): InventoryItem!
    submitInventoryCount(counts: [InventoryCountInput!]!): [InventoryCountResult!]!
    submitOpeningBalance(input: SubmitOpeningBalanceInput!): Boolean!

    createProduct(id: ID!, name: String!): Boolean!
    addProductVariant(productId: ID!, sku: String!, attributes: [AttributeInput!]!, trackingMode: TrackingMode!): Boolean!
    createKit(id: ID!, sku: String!, name: String!, components: [KitComponentInput!]!): Boolean!
    addKitComponent(kitId: ID!, variantId: ID!, quantity: Int!): Boolean!
    sellKit(input: SellKitInput!): Boolean!
    assembleKit(input: AssembleKitInput!): Boolean!
    disassembleKit(input: DisassembleKitInput!): Boolean!

    receiveSerializedItem(input: ReceiveSerializedInput!): Boolean!
    sellSerializedItem(input: SellSerializedInput!): Boolean!
    returnSerializedItem(input: ReturnSerializedInput!): Boolean!
    restockSerializedItem(input: RestockSerializedInput!): Boolean!
    writeOffSerializedItem(input: WriteOffSerializedInput!): Boolean!
    connectShopifyStore(input: ConnectShopifyInput!): Boolean!
    connectAmazonStore(input: ConnectAmazonInput!): Boolean!
    connectWooCommerceStore(input: ConnectWooCommerceInput!): Boolean!

    configureProductUom(input: ConfigureUomInput!): Boolean!
    addUomConversionRule(input: AddUomConversionRuleInput!): Boolean!
    removeUomConversionRule(input: RemoveUomConversionRuleInput!): Boolean!
    setUomUnits(input: SetUomUnitsInput!): Boolean!
    createJournalEntry(input: CreateJournalEntryInput!): Boolean!
    assignBarcode(input: AssignBarcodeInput!): Boolean!
    revokeBarcode(input: RevokeBarcodeInput!): Boolean!
    generateInternalBarcode(sku: String!, tenantId: ID!): String!
    dispatchBarcodeScan(rawScan: String!, context: ScanContext!, payload: ScanPayloadInput!): Boolean!
    createStockOnboarding(input: CreateStockOnboardingInput!): Boolean!
    saveStockOnboardingItems(input: SaveStockOnboardingItemsInput!): Boolean!
    submitStockOnboarding(id: ID!, actorId: ID!): Boolean!
    login(tenantId: ID!, actorId: ID, role: String, email: String, password: String): String!
    setup(orgName: String!, tenantId: ID!, adminName: String!, adminEmail: String!, adminPassword: String!): Boolean!
    inviteUser(tenantId: ID!, email: String!, role: String!): UserInvitationResult!
    updateUserRole(tenantId: ID!, userId: ID!, role: String!): Boolean!
    createWarehouseLocation(input: CreateWarehouseLocationInput!): WarehouseLocation!
    deleteWarehouseLocation(id: ID!): Boolean!

    createStockTransfer(input: CreateStockTransferInput!): StockTransfer!
    dispatchStockTransfer(id: ID!, actorId: ID!, tenantId: ID!): StockTransfer!
    receiveStockTransfer(id: ID!, actorId: ID!, tenantId: ID!): StockTransfer!
    cancelStockTransfer(id: ID!, actorId: ID!, tenantId: ID!): StockTransfer!

    createReplenishmentRule(input: CreateReplenishmentRuleInput!): ReplenishmentRule!
    toggleReplenishmentRule(id: ID!, isActive: Boolean!): ReplenishmentRule!
    evaluateReplenishment(tenantId: ID!): Boolean!

    createPurchaseOrder(input: CreatePurchaseOrderInput!): PurchaseOrder!
    placePurchaseOrder(id: ID!): PurchaseOrder!
    receivePurchaseOrder(id: ID!, actorId: ID!, tenantId: ID!): PurchaseOrder!
    cancelPurchaseOrder(id: ID!): PurchaseOrder!

    updateProductVariantCostingMethod(sku: String!, costingMethod: String!): ProductVariant!
    receiveStockWithLot(sku: String!, locationId: String!, quantity: Int!, unitCostCents: Int!, lotNumber: String!, expirationDate: String!): Boolean!
    markNotificationAsRead(id: ID!): Boolean!
    markAllNotificationsAsRead(tenantId: ID!): Boolean!

    # G2 — Tenant accounting configuration
    saveTenantAccountingConfig(input: SaveTenantAccountingConfigInput!): Boolean!

    # G5 — Outbox management
    retryOutboxEvent(id: ID!): Boolean!

    createWebhookSubscription(targetUrl: String!, secret: String!, eventTypes: [String!]!): WebhookSubscription!
    updateWebhookSubscription(id: ID!, targetUrl: String, secret: String, eventTypes: [String!], isActive: Boolean): WebhookSubscription!
    deleteWebhookSubscription(id: ID!): Boolean!

    # Eventual Consistency Audit
    runAudit(tenantId: ID!): AuditSummary!
    resolveAuditDiscrepancy(id: ID!, notes: String!): Boolean!

    # ERP Sync Integration Mutations (QuickBooks, NetSuite, Xero)
    syncQuickBooksJournal(realmId: String!, accessToken: String!, journalId: String!, sandboxMode: Boolean): String!
    syncNetSuiteJournal(accountId: String!, token: String!, journalId: String!): String!
    syncXeroJournal(xeroTenantId: String!, accessToken: String!, journalId: String!): String!

    # Enterprise Logistics & Unified ERP Integrations
  }

  type Subscription {
    barcodeScanned(tenantId: ID!): BarcodeScanEvent!
    stockChanged(tenantId: ID!): StockChangedEvent!
    webhookDeliveryFailed(tenantId: ID!): WebhookFailedEvent!
  }

  type BarcodeScanEvent {
    scanValue: String!
    symbology: String!
    context: String!
    status: String!
    time: String!
    payload: String!
  }

  type StockChangedEvent {
    sku: String!
    locationId: String!
    quantity: Int!
    allocated: Int!
    inTransit: Int!
    version: Int!
  }

  type WebhookFailedEvent {
    id: ID!
    targetUrl: String!
    eventType: String!
    payload: String!
    errorMessage: String!
    attemptCount: Int!
  }

  type Permission {
    id: ID!
    resource: String!
    action: String!
    description: String
  }

  type Role {
    id: ID!
    name: String!
    description: String
    isCustom: Boolean!
    permissions: [Permission!]!
  }

  type UserDTO {
    id: ID!
    email: String!
    name: String!
    role: String!
    active: Boolean!
  }

  type UserInvitationResult {
    userId: ID!
    temporaryPassword: String!
  }

  type DemandForecast {
    id: ID!
    sku: String!
    locationId: String!
    forecastedQuantity: Int!
    periodStart: String!
    periodEnd: String!
    confidenceLevel: Float!
    createdAt: String!
  }

  type DemandPlanningReportItem {
    sku: String!
    locationId: String!
    currentStock: Int!
    averageDailySales7d: Float!
    averageDailySales30d: Float!
    averageDailySales90d: Float!
    salesVelocity7d: Float!
    salesVelocity30d: Float!
    salesVelocity90d: Float!
    daysOfCover: Float
    runOutDate: String
    reorderPoint: Int!
    reorderQuantity: Int!
    safetyStock: Int!
    forecastedDemand30d: Int!
    confidenceLevel: Float!
    actionRequired: Boolean!
    recommendedOrderQuantity: Int!
  }

  type CarrierRate {
    carrier: String!
    serviceName: String!
    rateCents: Int!
    deliveryDays: Int!
  }

  type FulfillmentAllocation {
    locationId: String!
    quantity: Int!
  }

  type FulfillmentPlan {
    allocations: [FulfillmentAllocation!]!
    estimatedShippingCostCents: Int!
    totalDistanceKm: Float!
    splitCount: Int!
    score: Float!
  }

  type Shipment {
    id: ID!
    tenantId: ID!
    variantId: ID!
    quantity: Int!
    status: String!
    trackingNumber: String
    carrier: String
    labelUrl: String
    createdAt: String!
  }

  type StockVelocityBucket {
    bucket: String!
    unitsDispatched: Int!
    unitsReceived: Int!
    transactionCount: Int!
  }

  type AuditDiscrepancy {
    id: ID!
    tenantId: ID!
    type: String!
    referenceId: String!
    externalRefId: String
    description: String!
    status: String!
    occurredAt: String!
    resolvedAt: String
    resolutionNotes: String
  }

  type AuditSummary {
    shopifyDiscrepancies: Int!
    accountingDiscrepancies: Int!
  }

  type LotBatch {
    id: ID!
    tenantId: String!
    lotNumber: String!
    variantId: ID!
    status: String!
    manufacturedDate: String
    expirationDate: String
    supplierId: String
    quarantinedAt: String
    quarantineReason: String
    recalledAt: String
    createdAt: String!
  }

  type LotOrderImpact {
    orderId: String!
    quantity: Int!
  }

  type LotTraceabilityReport {
    lotNumber: String!
    variantId: ID!
    status: String!
    quarantineReason: String
    affectedCostLayersCount: Int!
    affectedOrders: [LotOrderImpact!]!
    affectedCustomers: [String!]!
  }

  type BackorderMatch {
    orderId: String!
    requiredQuantity: Int!
    priority: Int!
  }

  type CrossDockOpportunity {
    purchaseOrderId: String!
    variantId: ID!
    inboundQuantity: Int!
    matchingBackorders: [BackorderMatch!]!
    recommendedCrossDockQuantity: Int!
    destinationBay: String!
  }

  type AnomalyAlert {
    alertType: String!
    severity: String!
    confidence: Float!
    sku: String
    locationId: String
    actorId: String
    title: String!
    description: String!
    evidence: JSON!
    detectedAt: String!
  }

  type AnomalySummary {
    alerts: [AnomalyAlert!]!
    totalCritical: Int!
    totalHigh: Int!
    totalMedium: Int!
    totalLow: Int!
    overallRiskScore: Float!
  }

  type RebalanceRecommendation {
    sku: String!
    sourceWarehouseId: String!
    destWarehouseId: String!
    quantity: Int!
    priority: String!
    estimatedShippingCost: Float!
    sourceCurrentDoc: Float!
    destCurrentDoc: Float!
    sourceProjectedDoc: Float!
    destProjectedDoc: Float!
    urgencyReason: String!
  }

  type RebalanceMatrix {
    recommendations: [RebalanceRecommendation!]!
    matrix: JSON!
    summary: JSON!
  }

  type BillOfLading {
    bolNumber: String!
    carrier: String!
    originAddress: String!
    destinationAddress: String!
    weightKg: Float!
    totalPackages: Int!
    status: String!
    pdfBase64: String
    createdAt: String!
  }

  type SupplierScorecard {
    supplierId: String!
    onTimeRate: Float!
    inFullRate: Float!
    defectRate: Float!
    otifScore: Float!
    totalShipments: Int!
    evaluatedAt: String!
  }

  type ZplPrintResult {
    success: Boolean!
    jobId: String!
    printerName: String!
    zplCode: String!
    sentAt: String!
  }

  type DigitalTwinSimulationResult {
    scenarioId: String!
    durationSeconds: Int!
    totalOrdersProcessed: Int!
    averageFulfillmentTimeMinutes: Float!
    bottleneckBinId: String
    throughputPerHour: Float!
    pickerUtilizationRate: Float!
    congestionHotspots: [String!]!
  }

  type CopilotQueryResult {
    query: String!
    intent: String!
    insights: String!
    metricData: JSON
    suggestedActions: [String!]!
  }

  type EsgEmissionsReport {
    tenantId: String!
    period: String!
    transportEmissionsCo2eKg: Float!
    facilityEmissionsCo2eKg: Float!
    totalEmissionsCo2eKg: Float!
    emissionsIntensityPerOrder: Float!
    breakdownByMode: JSON!
    generatedAt: String!
  }



  extend type Mutation {
    generateBillOfLading(carrier: String!, originAddress: String!, destinationAddress: String!, weightKg: Float!, totalPackages: Int!): BillOfLading!
    inspectRMAItem(rmaNumber: String!, sku: String!, disposition: RMADisposition!, notes: String): JSON!
    submitSupplierASN(asnNumber: String!, supplierId: String!, expectedDelivery: String!, lineItemsJson: String!): JSON!
    printZplThermalLabel(printerName: String!, labelType: String!, barcodeValue: String!, subtitle: String): ZplPrintResult!
    runDigitalTwinSimulation(warehouseId: String!, orderWaveCount: Int!, activePickersCount: Int!): DigitalTwinSimulationResult!

    # Lot Quarantine & Recall Mutations
    quarantineLotBatch(lotNumber: String!, variantId: String!, reason: String!): LotBatch!
    recallLotBatch(lotNumber: String!, variantId: String!, reason: String!): LotBatch!
    releaseLotBatch(lotNumber: String!, variantId: String!): LotBatch!

    # Cross-Docking & Drop Ship Mutations
    evaluateCrossDocking(purchaseOrderId: String!, inboundItemsJson: String!, backordersJson: String!): CrossDockOpportunity!
    createDropShipOrder(orderId: String!, variantId: String!, quantity: Int!, supplierId: String!): JSON!

    # Shipping & ERP Sync Mutations
    generateShippingLabel(input: JSON): JSON!
    syncERPJournal(input: JSON): JSON!

    # --- Item 15: Operational Depth ---
    startCycleCount(tenantId: ID!, name: String!, abcClass: String, zone: String, isBlindCount: Boolean, locationId: ID): CycleCount!
    submitCycleCount(id: ID!, countedLines: JSON!, tenantId: ID): Boolean!
    submitASN(tenantId: ID!, poId: ID!, supplierId: ID!, expectedArrivalDate: String!, lines: [ASNLineInput!]!): ASN!
    markNotificationRead(id: ID!): Boolean!
  }

  type CycleCount {
    id: ID!
    tenantId: ID!
    name: String!
    status: String!
    abcClass: String
    zone: String
    isBlindCount: Boolean!
    assignedTo: ID
    createdAt: String!
  }

  type ASN {
    id: ID!
    tenantId: ID!
    poId: ID!
    supplierId: ID!
    expectedArrivalDate: String!
    status: String!
    lines: [ASNLine!]!
  }

  type ASNLine {
    sku: String!
    quantity: Int!
  }

  input ASNLineInput {
    sku: String!
    quantity: Int!
  }

  type Notification {
    id: ID!
    tenantId: ID!
    userId: ID!
    type: String!
    message: String!
    isRead: Boolean!
    createdAt: String!
  }

  type AgingBucket {
    bucket: String!
    sku: String!
    quantity: Int!
    value: Float!
  }

  type AgingReport {
    generatedAt: String!
    buckets: [AgingBucket!]!
  }

  extend type Query {
    getCycleCounts(tenantId: ID!): [CycleCount!]!
    getSupplierASNs(tenantId: ID!, supplierId: ID!): [ASN!]!
    getNotifications(tenantId: ID!, userId: ID!): [Notification!]!
    generateAgingReport(tenantId: ID!): AgingReport!
  }

  type Dimensions {
    length: Float!
    width: Float!
    height: Float!
  }

  type InboundScan {
    id: ID!
    tenantId: String!
    purchaseOrderId: String
    imageUrl: String!
    dimensions: Dimensions
    ocrText: String
    anomalyScore: Float!
    hasDamage: Boolean!
    status: String!
    createdAt: String!
  }

  extend type Mutation {
    analyzeInboundImage(base64Image: String!, poId: String): InboundScan!
    approveInboundScan(id: ID!): InboundScan!
    assignRfidTag(epc: String!, sku: String!, serialNumber: String!): Boolean!
    clearCache(tenantId: String): Boolean!
  }

  type RfidTag {
    epc: String!
    sku: String!
    serialNumber: String!
    status: String!
  }

  type CacheStats {
    hits: Int!
    misses: Int!
    hitRatio: Float!
    invalidations: Int!
    activeKeysCount: Int!
  }

  type ComplianceLedgerEntry {
    id: ID!
    tenantId: String!
    sequenceNumber: Int!
    eventType: String!
    timestamp: String!
    hash: String!
    previousHash: String!
    payload: String!
  }

  type ComplianceVerificationResult {
    isValid: Boolean!
    failedSequenceNumber: Int
    reason: String
  }

  type ReconstructedStockLevel {
    sku: String!
    locationId: String!
    quantity: Int!
  }

  type ReconstructedState {
    tenantId: String!
    timestamp: String!
    eventsReplayedCount: Int!
    stockLevels: [ReconstructedStockLevel!]!
  }

  type SlottingSuggestion {
    sku: String!
    currentLocationId: String!
    recommendedLocationId: String!
    reason: String
    estimatedSavings: Float!
  }

  extend type Query {
    rfidTags(tenantId: ID!): [RfidTag!]!
    cacheStats: CacheStats!
    complianceLedger(tenantId: String!): [ComplianceLedgerEntry!]!
    verifyComplianceLedger(tenantId: String!): ComplianceVerificationResult!
    reconstructState(tenantId: String!, timestamp: String): ReconstructedState!
    replayAudit(tenantId: String!, upToTimestamp: String): [ComplianceLedgerEntry!]!
    slottingSuggestions: [SlottingSuggestion!]!
    webhookDeliveries: [WebhookDelivery!]!
  }
`;






