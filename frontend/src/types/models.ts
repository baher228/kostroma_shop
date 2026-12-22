export type Role = 'manager' | 'worker' | 'store_tablet';

export type SessionUser = {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  fullName: string;
  role: Role;
  shopId: string | null;
  shopName: string | null;
};

export type Session = {
  token: string;
  user: SessionUser;
};

export type ColumnKey =
  | 'packCount'
  | 'stockTue'
  | 'orderThu'
  | 'stockWed'
  | 'stockThu'
  | 'orderSat'
  | 'stockFri'
  | 'stockSun'
  | 'orderTue'
  | 'stockMon';

export type StockValues = Record<ColumnKey, string>;

export type StockRow = {
  id: string;
  name: string;
  values: StockValues;
};

export type Shop = {
  id: string;
  name: string;
  machineNumber: number;
};

export type BusinessCategory = 'Хлеб' | 'Молоко' | 'Деликатесы' | 'Сыр' | 'Мороженое' | 'Курица';
export type ProductCategory = string;

export type StockTableRow = {
  manualPosition?: number | null;
  lineAfter?: boolean | null;
  isActive?: boolean;
  productId: string;
  name: string;
  businessCategory: BusinessCategory;
  category: ProductCategory;
  packType: string | null;
  unitsInPack: number | null;
  packWeightKg: number | null;
  orderQuantum: number | null;
  shelfLifeDays: number | null;
  unitPriceRubVat: number | null;
  minStockUnits: number | null;
  maxStockUnits: number | null;
  inventoryPrice?: number | null;
  values: Record<string, string>;
  dashboardOverrides?: Record<string, string>;
};

export type InventorySubmissionItem = {
  productId: string;
  name: string;
  inventoryPrice: number | null;
  quantity: number | null;
};

export type InventorySubmission = {
  id: string;
  dayDate: string;
  submittedAt: string;
  items: InventorySubmissionItem[];
};

export type StockTable = {
  shop: Shop;
  businessCategory: BusinessCategory;
  subcategories: ProductCategory[];
  from: string;
  to: string;
  dates: string[];
  rows: StockTableRow[];
  inventoryCounts?: Record<string, string>;
  inventorySubmissions?: Record<string, { submittedAt: string }>;
};

export type ColumnType = 'base' | 'stock' | 'order';

export type TableColumn = {
  key: ColumnKey;
  label: string;
  type: ColumnType;
};

export type TaskStatus = 'open' | 'done';
export type TaskPhotoReviewStatus = 'none' | 'pending' | 'approved' | 'declined';
export type PlannedTask = { seriesId: string; title: string; deadlineAt: string };

export type Task = {
  id: string;
  groupId?: string | null;
  seriesId?: string | null;
  instructionPhotoUrl?: string | null;
  title: string;
  assigneeId: string;
  assigneeDisplayName: string;
  createdById: string;
  createdByDisplayName: string;
  status: TaskStatus;
  createdAt: string;
  completedAt: string | null;
  deadlineAt: string | null;
  requiresPhotoConfirmation: boolean;
  photoConfirmationUrl: string | null;
  photoConfirmedAt: string | null;
  photoReviewStatus: TaskPhotoReviewStatus;
  photoReviewedAt: string | null;
  photoDeletesAt: string | null;
  overdue: boolean;
};

export type StoreTablet = {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  fullName: string;
};

export type ManagedUser = {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  fullName: string;
  role: Role;
  shopId: string | null;
  shopName: string | null;
};

export type SupportCategory = 'technical_failure' | 'suppliers_failure' | 'client_conflict';
export type SupportThreadStatus = 'open' | 'resolved';

export type SupportMessage = {
  id: string;
  threadId: string;
  authorId: string;
  authorDisplayName: string;
  body: string;
  photoUrl: string | null;
  createdAt: string;
};

export type SupportThread = {
  id: string;
  category: SupportCategory;
  subject: string;
  createdById: string;
  createdByDisplayName: string;
  status: SupportThreadStatus;
  createdAt: string;
  updatedAt: string;
  messages: SupportMessage[];
};

export type SellerOrder = {
  id: string;
  shopId: string;
  shopName: string | null;
  productId: string;
  productName: string;
  businessCategory: BusinessCategory;
  stockOnHand: number | null;
  requestedPacks: number;
  requestedUnits: number;
  autoSuggested: boolean;
  orderDate: string | null;
  status: 'new' | 'processed';
  createdAt: string;
};

export type WorkerCheckInStatus = {
  workerId: string;
  workerDisplayName: string;
  status: 'in' | 'out';
  lastChangedAt: string;
  shopId: string | null;
  shopName: string | null;
  source: 'manual' | 'tablet_qr';
  scannedByTabletId: string | null;
  scannedByTabletDisplayName: string | null;
};

export type WorkerCheckInEvent = {
  id: string;
  workerId: string;
  workerDisplayName: string;
  status: 'in' | 'out';
  eventAt: string;
  shopId: string | null;
  shopName: string | null;
  source: 'manual' | 'tablet_qr';
  scannedByTabletId: string | null;
  scannedByTabletDisplayName: string | null;
};

export type FobChallenge = {
  payload: string;
  expiresAt: string;
  refreshAfterSeconds: number;
};

export type OrderValueEntry = {
  shopId: string;
  productId: string;
  orderDate: string;
  packs: number;
};

export type OrderSheetRow = {
  manualPosition?: number | null;
  lineAfter?: boolean | null;
  isActive?: boolean;
  productId: string;
  productName: string;
  businessCategory: BusinessCategory;
  category: string;
  packType: string | null;
  unitsInPack: number | null;
  packWeightKg: number | null;
  shelfLifeDays: number | null;
  unitPriceRubVat: number | null;
  shopValues: Record<string, number>;
  total: number;
};

export type OrderSheet = {
  date: string;
  shops: Shop[];
  rows: OrderSheetRow[];
  subcategories?: ProductCategory[];
};

export type DeliverySupplier = {
  id: string;
  shopId: string;
  name: string;
  windowStartMinutes: number;
  windowEndMinutes: number;
  weekdays: number[];
  scheduleStartsOn?: string | null;
  createdAt: string;
};

export type DeliveryReceipt = {
  supplierId: string;
  date: string;
  receivedAt: string;
  markedAt: string;
  hasInvoicePhoto: boolean;
};
