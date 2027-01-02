import {
  pgTable,
  text,
  integer,
  bigint,
  numeric,
  timestamp,
  boolean,
  jsonb,
  uuid,
  primaryKey,
  uniqueIndex,
  index,
  foreignKey,
  check
} from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// 1. Projects Dimension
export const projects = pgTable("projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  label: text("label"),
  description: text("description"),
  icon: text("icon").default("folder"),
  color: text("color").default("#3b82f6"),
  status: text("status").default("active").notNull(), // active, paused, archived, completed
  startDate: timestamp("start_date"),
  endDate: timestamp("end_date"),
  pricingSettings: jsonb("pricing_settings").default({ defaultMarginPercent: 25 }),
  commissionSettings: jsonb("commission_settings").default({ defaultRatePercent: 5 }),
  accountingSettings: jsonb("accounting_settings").default({ taxEnabled: false, defaultTaxRate: 10 }),
  managerEmployeeId: uuid("manager_employee_id"),
  logoUrl: text("logo_url"),
  targetMonthlySales: numeric("target_monthly_sales", { precision: 15, scale: 2 }).default("0"),
  targetYearlySales: numeric("target_yearly_sales", { precision: 15, scale: 2 }).default("0"),
  targetCustomerCount: integer("target_customer_count").default(0),
  targetProfit: numeric("target_profit", { precision: 15, scale: 2 }).default("0"),
  targetCollection: numeric("target_collection", { precision: 15, scale: 2 }).default("0"),
  independentSalesAllowed: boolean("independent_sales_allowed").default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 2. Customers CRM
export const customers = pgTable("customers", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  storeName: text("store_name"),
  mobile: text("mobile").notNull(),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  city: text("city"),
  region: text("region"),
  postalCode: text("postal_code"),
  latitude: numeric("latitude", { precision: 10, scale: 6 }),
  longitude: numeric("longitude", { precision: 10, scale: 6 }),
  paymentTermsDays: integer("payment_terms_days"),
  creditLimit: numeric("credit_limit", { precision: 15, scale: 2 }),
  assignedEmployeeId: uuid("assigned_employee_id"),
  status: text("status").default("active").notNull(), // active, inactive, churned
  healthScore: integer("health_score").default(85).notNull(), // 0..100
  healthStatus: text("health_status").default("green").notNull(), // green, yellow, red
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const customerProjectMemberships = pgTable("customer_project_memberships", {
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  assignedAt: timestamp("assigned_at").defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.customerId, t.projectId] })
]);

export const customerHealthLogs = pgTable("customer_health_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  previousScore: integer("previous_score").notNull(),
  newScore: integer("new_score").notNull(),
  previousStatus: text("previous_status").notNull(),
  newStatus: text("new_status").notNull(),
  breakdown: jsonb("breakdown").notNull(), // recency, frequency, monetary, overdue, returns
  reason: text("reason"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 3. Employees / Visitors
export const employees = pgTable("employees", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  mobile: text("mobile").notNull(),
  phone: text("phone"),
  nationalId: text("national_id"),
  avatarUrl: text("avatar_url"),
  birthDate: timestamp("birth_date"),
  address: text("address"),
  description: text("description"),
  cooperationType: text("cooperation_type").default("visitor").notNull(),
  role: text("role").default("visitor").notNull(),
  status: text("status").default("active").notNull(),
  offboardingStage: text("offboarding_stage").default("active").notNull(),
  startedAt: timestamp("started_at").defaultNow(),
  activityScope: text("activity_scope"),
  managerId: uuid("manager_id"),
  baseSalary: numeric("base_salary", { precision: 15, scale: 2 }).default("0"),
  commissionRatePercent: numeric("commission_rate_percent", { precision: 5, scale: 2 }).default("5"),
  commissionBase: text("commission_base").default("sales_total").notNull(), // sales_total, net_profit
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const employeeProjectMemberships = pgTable("employee_project_memberships", {
  employeeId: uuid("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  assignedAt: timestamp("assigned_at").defaultNow().notNull(),
}, (t) => [
  primaryKey({ columns: [t.employeeId, t.projectId] })
]);

export const customerAssignments = pgTable("customer_assignments", {
  id: uuid("id").defaultRandom().primaryKey(),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  employeeId: uuid("employee_id").references(() => employees.id),
  projectId: uuid("project_id").references(() => projects.id),
  assignedAt: timestamp("assigned_at").defaultNow().notNull(),
  assignedBy: text("assigned_by").default("system"),
  assignmentReason: text("assignment_reason"),
  status: text("status").default("active").notNull(),
  endedAt: timestamp("ended_at"),
});

export const roles = pgTable("roles", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  projectScoped: boolean("project_scoped").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const permissions = pgTable("permissions", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
});

export const rolePermissions = pgTable("role_permissions", {
  roleId: uuid("role_id").notNull().references(() => roles.id, { onDelete: "cascade" }),
  permissionId: uuid("permission_id").notNull().references(() => permissions.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.roleId, t.permissionId] })]);

export const employeeAccounts = pgTable("employee_accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  employeeId: uuid("employee_id").notNull().unique().references(() => employees.id, { onDelete: "cascade" }),
  username: text("username").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  roleId: uuid("role_id").references(() => roles.id),
  status: text("status").default("active").notNull(),
  lastLoginAt: timestamp("last_login_at"),
  sessionInvalidBefore: timestamp("session_invalid_before"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const employeePermissions = pgTable("employee_permissions", {
  employeeId: uuid("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  permissionId: uuid("permission_id").notNull().references(() => permissions.id, { onDelete: "cascade" }),
  granted: boolean("granted").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [primaryKey({ columns: [t.employeeId, t.permissionId] })]);

export const authLoginAttempts = pgTable("auth_login_attempts", {
  key: text("key").primaryKey(),
  attempts: integer("attempts").default(0).notNull(),
  windowStartedAt: timestamp("window_started_at").defaultNow().notNull(),
  blockedUntil: timestamp("blocked_until"),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const employeeProjectAssignments = pgTable("employee_project_assignments", {
  id: uuid("id").defaultRandom().primaryKey(),
  employeeId: uuid("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  role: text("role").default("member").notNull(),
  startedAt: timestamp("started_at").defaultNow().notNull(),
  endedAt: timestamp("ended_at"),
  status: text("status").default("active").notNull(),
  commissionRate: numeric("commission_rate", { precision: 5, scale: 2 }),
  projectSalary: numeric("project_salary", { precision: 15, scale: 2 }).default("0"),
  permissionSet: jsonb("permission_set").default({}),
}, (t) => [uniqueIndex("uniq_employee_project_assignment").on(t.employeeId, t.projectId)]);

export const projectCompensations = pgTable("project_compensations", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  employeeId: uuid("employee_id").notNull().references(() => employees.id),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  effectiveStartDate: timestamp("effective_start_date").defaultNow().notNull(),
  effectiveEndDate: timestamp("effective_end_date"),
  status: text("status").default("active").notNull(),
  notes: text("notes"),
});

export const projectTargets = pgTable("project_targets", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  salesTarget: numeric("sales_target", { precision: 15, scale: 2 }).default("0"),
  customerTarget: integer("customer_target").default(0),
  profitTarget: numeric("profit_target", { precision: 15, scale: 2 }).default("0"),
  collectionTarget: numeric("collection_target", { precision: 15, scale: 2 }).default("0"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 4. Suppliers
export const suppliers = pgTable("suppliers", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  contactPerson: text("contact_person"),
  mobile: text("mobile").notNull(),
  phone: text("phone"),
  email: text("email"),
  address: text("address"),
  city: text("city").default("تهران"),
  partnerCategory: text("partner_category"),
  notes: text("notes"),
  payableBalance: numeric("payable_balance", { precision: 15, scale: 2 }).default("0"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 5. Raw Materials Module
export const rawMaterials = pgTable("raw_materials", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  unit: text("unit").default("کیلوگرم").notNull(), // kg, liter, piece, pack, carton
  unitConversionFactor: numeric("unit_conversion_factor", { precision: 10, scale: 4 }).default("1.0000"), // e.g., 1 carton = 18 pieces
  secondaryUnit: text("secondary_unit"),
  stockQuantity: numeric("stock_quantity", { precision: 15, scale: 4 }).default("0").notNull(),
  minStockQuantity: numeric("min_stock_quantity", { precision: 15, scale: 4 }).default("10").notNull(),
  currentCost: numeric("current_cost", { precision: 15, scale: 2 }).default("0").notNull(), // latest cost per unit
  averageCost: numeric("average_cost", { precision: 15, scale: 2 }).default("0").notNull(), // weighted avg cost
  supplierId: uuid("supplier_id").references(() => suppliers.id),
  costPolicy: text("cost_policy").default("average").notNull(), // average, fifo, latest
  status: text("status").default("active").notNull(), // active, inactive, archived
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const rawMaterialPriceHistory = pgTable("raw_material_price_history", {
  id: uuid("id").defaultRandom().primaryKey(),
  rawMaterialId: uuid("raw_material_id").notNull().references(() => rawMaterials.id, { onDelete: "cascade" }),
  oldCost: numeric("old_cost", { precision: 15, scale: 2 }).notNull(),
  newCost: numeric("new_cost", { precision: 15, scale: 2 }).notNull(),
  changePercent: numeric("change_percent", { precision: 7, scale: 2 }).notNull(),
  reason: text("reason").default("manual_edit"), // manual_edit, purchase, inflation_adjustment
  sourceReference: text("source_reference"), // e.g. purchase invoice #
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 6. Products & Recipes
export const products = pgTable("products", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  category: text("category").default("عمومی").notNull(),
  unit: text("unit").default("عدد").notNull(),
  packQuantity: integer("pack_quantity").default(1),
  imageUrl: text("image_url"),
  description: text("description"),
  basePrice: numeric("base_price", { precision: 15, scale: 2 }).default("0").notNull(),
  calculatedCost: numeric("calculated_cost", { precision: 15, scale: 2 }).default("0").notNull(), // calculated from BOM
  stockQuantity: numeric("stock_quantity", { precision: 15, scale: 4 }).default("0").notNull(),
  minStockQuantity: numeric("min_stock_quantity", { precision: 15, scale: 4 }).default("5").notNull(),
  targetStockQuantity: numeric("target_stock_quantity", { precision: 15, scale: 4 }).default("50"),
  commissionRatePercent: numeric("commission_rate_percent", { precision: 5, scale: 2 }).default("5"),
  status: text("status").default("active").notNull(), // active, inactive, archived
  isSpecial: boolean("is_special").default(false).notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Special Products Module (محصولات اختصاصی)
export const specialProducts = pgTable("special_products", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(), // e.g. SPC-0001
  name: text("name").notNull(),
  category: text("category").default("اختصاصی").notNull(),
  unit: text("unit").default("عدد").notNull(), // عدد, لیتر, کیلوگرم, متر, بسته, ...
  imageUrl: text("image_url"),
  description: text("description"),
  basePrice: numeric("base_price", { precision: 15, scale: 2 }).default("0"),
  stockQuantity: numeric("stock_quantity", { precision: 15, scale: 4 }).default("0"),
  minStockQuantity: numeric("min_stock_quantity", { precision: 15, scale: 4 }).default("0"),
  status: text("status").default("active").notNull(), // active, inactive
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Code Sequences for Monotonic Unique Identifiers (PRD-0001, SPC-0001)
export const codeSequences = pgTable("code_sequences", {
  id: text("id").primaryKey(), // 'product', 'special_product'
  lastValue: integer("last_value").default(0).notNull(),
  prefix: text("prefix").notNull(), // 'PRD-', 'SPC-'
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const productRecipes = pgTable("product_recipes", {
  id: uuid("id").defaultRandom().primaryKey(),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  rawMaterialId: uuid("raw_material_id").notNull().references(() => rawMaterials.id, { onDelete: "cascade" }),
  quantityRequired: numeric("quantity_required", { precision: 15, scale: 4 }).notNull(), // amount of raw material needed per unit product
  wastagePercent: numeric("wastage_percent", { precision: 5, scale: 2 }).default("0"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const projectProductPrices = pgTable("project_product_prices", {
  id: uuid("id").defaultRandom().primaryKey(),
  projectId: uuid("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id, { onDelete: "cascade" }),
  customPrice: numeric("custom_price", { precision: 15, scale: 2 }).notNull(),
  effectiveStartDate: timestamp("effective_start_date").defaultNow(),
  effectiveEndDate: timestamp("effective_end_date"),
  overrideCommissionRate: numeric("override_commission_rate", { precision: 5, scale: 2 }),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  // Prompt REQUIREMENT: Unique constraint strictly on (projectId + productId)
  uniqueIndex("uniq_project_product_price").on(t.projectId, t.productId)
]);

// 7. Warehouses & Multi-Warehouse Inventory Ledger
export const warehouses = pgTable("warehouses", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  type: text("type").default("central").notNull(), // central, raw_materials, finished_goods, vehicle, project, consignment
  projectId: uuid("project_id").references(() => projects.id),
  address: text("address"),
  isDefault: boolean("is_default").default(false),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const inventoryLedger = pgTable("inventory_ledger", {
  id: uuid("id").defaultRandom().primaryKey(),
  warehouseId: uuid("warehouse_id").notNull().references(() => warehouses.id),
  itemType: text("item_type").notNull(), // product, raw_material
  itemId: uuid("item_id").notNull(), // reference product.id or rawMaterial.id
  transactionType: text("transaction_type").notNull(), // purchase, sale, sales_return, production_input, production_output, adjustment, transfer, damage, consignment_out, consignment_return
  quantityChange: numeric("quantity_change", { precision: 15, scale: 4 }).notNull(), // positive for IN, negative for OUT
  quantityBefore: numeric("quantity_before", { precision: 15, scale: 4 }).notNull(),
  quantityAfter: numeric("quantity_after", { precision: 15, scale: 4 }).notNull(),
  unitCostSnapshot: numeric("unit_cost_snapshot", { precision: 15, scale: 2 }).default("0"),
  totalCostSnapshot: numeric("total_cost_snapshot", { precision: 15, scale: 2 }).default("0"),
  referenceType: text("reference_type"), // invoice, purchase, production_batch, consignment, manual_adjustment
  referenceId: uuid("reference_id"),
  projectId: uuid("project_id").references(() => projects.id),
  notes: text("notes"),
  createdById: uuid("created_by_id"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 8. Purchases & Supplier Items
export const purchases = pgTable("purchases", {
  id: uuid("id").defaultRandom().primaryKey(),
  purchaseNumber: text("purchase_number").notNull().unique(),
  supplierId: uuid("supplier_id").notNull().references(() => suppliers.id),
  projectId: uuid("project_id").references(() => projects.id),
  purchaseDate: timestamp("purchase_date").defaultNow().notNull(),
  subtotal: numeric("subtotal", { precision: 15, scale: 2 }).default("0").notNull(),
  discount: numeric("discount", { precision: 15, scale: 2 }).default("0"),
  tax: numeric("tax", { precision: 15, scale: 2 }).default("0"),
  grandTotal: numeric("grand_total", { precision: 15, scale: 2 }).default("0").notNull(),
  paidAmount: numeric("paid_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  status: text("status").default("completed").notNull(), // draft, completed, cancelled
  paymentStatus: text("payment_status").default("unpaid").notNull(), // unpaid, partial, paid
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const purchaseItems = pgTable("purchase_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  purchaseId: uuid("purchase_id").notNull().references(() => purchases.id, { onDelete: "cascade" }),
  itemType: text("item_type").default("raw_material").notNull(), // raw_material, product
  itemId: uuid("item_id").notNull(),
  quantity: numeric("quantity", { precision: 15, scale: 4 }).notNull(),
  unit: text("unit").notNull(),
  unitCost: numeric("unit_cost", { precision: 15, scale: 2 }).notNull(),
  totalCost: numeric("total_cost", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 9. Production Batches
export const productionBatches = pgTable("production_batches", {
  id: uuid("id").defaultRandom().primaryKey(),
  batchNumber: text("batch_number").notNull().unique(),
  productId: uuid("product_id").notNull().references(() => products.id),
  projectId: uuid("project_id").references(() => projects.id),
  quantityProduced: numeric("quantity_produced", { precision: 15, scale: 4 }).notNull(),
  totalMaterialCost: numeric("total_material_cost", { precision: 15, scale: 2 }).default("0").notNull(),
  laborCost: numeric("labor_cost", { precision: 15, scale: 2 }).default("0"),
  overheadCost: numeric("overhead_cost", { precision: 15, scale: 2 }).default("0"),
  packagingCost: numeric("packaging_cost", { precision: 15, scale: 2 }).default("0"),
  totalBatchCost: numeric("total_batch_cost", { precision: 15, scale: 2 }).default("0").notNull(),
  unitCost: numeric("unit_cost", { precision: 15, scale: 2 }).default("0").notNull(),
  productionDate: timestamp("production_date").defaultNow().notNull(),
  status: text("status").default("completed").notNull(), // planned, in_progress, completed, cancelled
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const productionBatchItems = pgTable("production_batch_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  batchId: uuid("batch_id").notNull().references(() => productionBatches.id, { onDelete: "cascade" }),
  rawMaterialId: uuid("raw_material_id").notNull().references(() => rawMaterials.id),
  quantityConsumed: numeric("quantity_consumed", { precision: 15, scale: 4 }).notNull(),
  unitCostSnapshot: numeric("unit_cost_snapshot", { precision: 15, scale: 2 }).notNull(),
  totalCostSnapshot: numeric("total_cost_snapshot", { precision: 15, scale: 2 }).notNull(),
  wasteQuantity: numeric("waste_quantity", { precision: 15, scale: 4 }).default("0"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 10. Invoices & Invoice Items
export const invoices = pgTable("invoices", {
  requestKey: text("request_key").unique(),
  requestHash: text("request_hash"),
  id: uuid("id").defaultRandom().primaryKey(),
  invoiceNumber: text("invoice_number").notNull().unique(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  projectId: uuid("project_id").references(() => projects.id),
  salesMode: text("sales_mode").default("direct").notNull(), // direct, visitor, visitor_intermediary, intermediary
  employeeId: uuid("employee_id").references(() => employees.id), // Salesperson / Visitor
  intermediaryEmployeeId: uuid("intermediary_employee_id").references(() => employees.id), // Intermediary
  invoiceDate: timestamp("invoice_date").defaultNow().notNull(),
  dueDate: timestamp("due_date"),
  subtotal: numeric("subtotal", { precision: 15, scale: 2 }).default("0").notNull(),
  lineDiscountsTotal: numeric("line_discounts_total", { precision: 15, scale: 2 }).default("0"),
  invoiceDiscount: numeric("invoice_discount", { precision: 15, scale: 2 }).default("0"),
  taxTotal: numeric("tax_total", { precision: 15, scale: 2 }).default("0"),
  grandTotal: numeric("grand_total", { precision: 15, scale: 2 }).default("0").notNull(),
  cogsTotal: numeric("cogs_total", { precision: 15, scale: 2 }).default("0").notNull(),
  grossProfitTotal: numeric("gross_profit_total", { precision: 15, scale: 2 }).default("0").notNull(),
  paidAmount: numeric("paid_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  balanceDue: numeric("balance_due", { precision: 15, scale: 2 }).default("0").notNull(),
  paymentStatus: text("payment_status").default("unpaid").notNull(), // unpaid, partial, paid, overdue
  settlementDate: timestamp("settlement_date"),
  status: text("status").default("issued").notNull(), // issued, cancelled, reversed, corrected
  reversalReason: text("reversal_reason"),
  commissionSnapshot: jsonb("commission_snapshot"),
  priceSnapshot: jsonb("price_snapshot"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const invoiceItems = pgTable("invoice_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  productId: uuid("product_id").references(() => products.id),
  productNameSnapshot: text("product_name_snapshot").notNull(),
  isCustom: boolean("is_custom").default(false),
  customUnit: text("custom_unit").default("عدد"),
  customNotes: text("custom_notes"),
  quantity: numeric("quantity", { precision: 15, scale: 4 }).notNull(),
  unitPrice: numeric("unit_price", { precision: 15, scale: 2 }).notNull(),
  unitCostSnapshot: numeric("unit_cost_snapshot", { precision: 15, scale: 2 }).default("0").notNull(),
  discountAmount: numeric("discount_amount", { precision: 15, scale: 2 }).default("0"),
  lineTotal: numeric("line_total", { precision: 15, scale: 2 }).notNull(),
  lineCogs: numeric("line_cogs", { precision: 15, scale: 2 }).default("0").notNull(),
  lineProfit: numeric("line_profit", { precision: 15, scale: 2 }).default("0").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Orders are operational documents only. They intentionally have no payment,
// account or inventory-ledger relation until an atomic conversion to invoice.
export const orders = pgTable("orders", {
  requestKey: text("request_key").unique(),
  requestHash: text("request_hash"),
  id: uuid("id").defaultRandom().primaryKey(),
  orderNumber: text("order_number").notNull().unique(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  projectId: uuid("project_id").references(() => projects.id),
  employeeId: uuid("employee_id").references(() => employees.id),
  status: text("status").default("open").notNull(), // open, ready, converted, cancelled
  deliveryDate: timestamp("delivery_date"),
  notes: text("notes"),
  convertedInvoiceId: uuid("converted_invoice_id").unique().references(() => invoices.id),
  createdById: text("created_by_id").default("system_user").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("idx_orders_status").on(t.status),
  index("idx_orders_customer").on(t.customerId),
  index("idx_orders_project").on(t.projectId),
]);

export const orderItems = pgTable("order_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  orderId: uuid("order_id").notNull().references(() => orders.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id),
  productNameSnapshot: text("product_name_snapshot").notNull(),
  quantity: numeric("quantity", { precision: 15, scale: 4 }).notNull(),
  unitPriceSnapshot: numeric("unit_price_snapshot", { precision: 15, scale: 2 }).notNull(),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [index("idx_order_items_order").on(t.orderId)]);

// 11. Accounts & Financial Transactions & Payments
export const accounts = pgTable("accounts", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  name: text("name").notNull(),
  type: text("type").notNull(), // cash, bank, receivable, payable, revenue, cogs, expense, equity
  accountNumber: text("account_number"),
  bankName: text("bank_name"),
  balance: numeric("balance", { precision: 15, scale: 2 }).default("0").notNull(),
  isDefault: boolean("is_default").default(false),
  status: text("status").default("active").notNull(), // active, archived
  archivedAt: timestamp("archived_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const accountBalanceAdjustments = pgTable("account_balance_adjustments", {
  id: uuid("id").defaultRandom().primaryKey(),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "restrict" }),
  oldBalance: numeric("old_balance", { precision: 15, scale: 2 }).notNull(),
  newBalance: numeric("new_balance", { precision: 15, scale: 2 }).notNull(),
  delta: numeric("delta", { precision: 15, scale: 2 }).notNull(),
  reason: text("reason").notNull(),
  adjustedAt: timestamp("adjusted_at").notNull(),
  createdById: uuid("created_by_id").references(() => employees.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [index("idx_account_adjustments_account_date").on(t.accountId, t.adjustedAt)]);

export const payments = pgTable("payments", {
  sourceType: text("source_type"),
  sourceId: uuid("source_id"),
  originalPaymentId: uuid("original_payment_id").unique(),
  title: text("title"),
  counterparty: text("counterparty"),
  requestKey: text("request_key").unique(),
  requestHash: text("request_hash"),
  id: uuid("id").defaultRandom().primaryKey(),
  paymentNumber: text("payment_number").notNull().unique(),
  customerId: uuid("customer_id").references(() => customers.id),
  supplierId: uuid("supplier_id").references(() => suppliers.id),
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  projectId: uuid("project_id").references(() => projects.id),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  paymentType: text("payment_type").notNull(), // customer_receipt, supplier_payment, expense_payment, commission_payout, salary_payout
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  paymentDate: timestamp("payment_date").defaultNow().notNull(),
  paymentMethod: text("payment_method").default("pos").notNull(), // cash, pos, card_transfer, cheque, bank_transfer
  referenceNumber: text("reference_number"),
  status: text("status").default("completed").notNull(), // pending, completed, bounced, cancelled
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  foreignKey({ columns: [t.originalPaymentId], foreignColumns: [t.id], name: "payments_original_payment_id_fkey" }),
]);

export const paymentAllocations = pgTable("payment_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  paymentId: uuid("payment_id").notNull().references(() => payments.id, { onDelete: "cascade" }),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  allocatedAmount: numeric("allocated_amount", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 12. Commission Engine & Payroll
export const commissionRules = pgTable("commission_rules", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  projectId: uuid("project_id").references(() => projects.id),
  productId: uuid("product_id").references(() => products.id),
  employeeId: uuid("employee_id").references(() => employees.id),
  ruleType: text("rule_type").default("percentage").notNull(), // percentage, fixed, receipt_percentage
  rateValue: numeric("rate_value", { precision: 15, scale: 2 }).notNull(),
  commissionBase: text("commission_base").default("sales_total").notNull(), // sales_total, net_profit
  effectiveStartDate: timestamp("effective_start_date"),
  effectiveEndDate: timestamp("effective_end_date"),
  isActive: boolean("is_active").default(true),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const commissionLedger = pgTable("commission_ledger", {
  id: uuid("id").defaultRandom().primaryKey(),
  employeeId: uuid("employee_id").notNull().references(() => employees.id),
  recipientEmployeeId: uuid("recipient_employee_id").references(() => employees.id),
  commissionType: text("commission_type").default("employee").notNull(),
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  projectId: uuid("project_id").references(() => projects.id),
  ruleSnapshot: jsonb("rule_snapshot").notNull(),
  baseAmount: numeric("base_amount", { precision: 15, scale: 2 }).notNull(),
  commissionAmount: numeric("commission_amount", { precision: 15, scale: 2 }).notNull(),
  status: text("status").default("pending").notNull(), // calculated, pending, payable, paid, reversed
  paymentId: uuid("payment_id").references(() => payments.id),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// Additive allocation history enables collection-based, partial commission
// payouts while preserving legacy commission_ledger.payment_id rows.
export const commissionPaymentAllocations = pgTable("commission_payment_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  commissionLedgerId: uuid("commission_ledger_id").notNull().references(() => commissionLedger.id),
  paymentId: uuid("payment_id").notNull().references(() => payments.id),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("uniq_commission_payment_allocation").on(t.commissionLedgerId, t.paymentId),
  index("idx_commission_payment_allocation_ledger").on(t.commissionLedgerId),
  index("idx_commission_payment_allocation_payment").on(t.paymentId),
]);

export const payrollRecords = pgTable("payroll_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  periodName: text("period_name").notNull(), // e.g. "فروردین 1403"
  employeeId: uuid("employee_id").notNull().references(() => employees.id),
  projectId: uuid("project_id").references(() => projects.id),
  baseSalary: numeric("base_salary", { precision: 15, scale: 2 }).default("0").notNull(),
  commissionEarned: numeric("commission_earned", { precision: 15, scale: 2 }).default("0").notNull(),
  bonus: numeric("bonus", { precision: 15, scale: 2 }).default("0"),
  advances: numeric("advances", { precision: 15, scale: 2 }).default("0"),
  deductions: numeric("deductions", { precision: 15, scale: 2 }).default("0"),
  netPayable: numeric("net_payable", { precision: 15, scale: 2 }).notNull(),
  status: text("status").default("draft").notNull(), // draft, approved, paid
  paymentId: uuid("payment_id").references(() => payments.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 13. Expenses
export const atelierExpenseCategories = pgTable("atelier_expense_categories", {
  code: text("code").primaryKey(),
  title: text("title").notNull(),
  active: boolean("active").default(true).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const atelierAiActions = pgTable("atelier_ai_actions", {
  id: uuid("id").primaryKey(),
  actorId: uuid("actor_id").notNull().references(() => employees.id),
  operation: text("operation").notNull(),
  targetId: text("target_id"),
  parameters: jsonb("parameters").notNull(),
  status: text("status").default("pending").notNull(),
  result: jsonb("result"),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [index("idx_atelier_ai_actions_actor_status_expiry").on(t.actorId, t.status, t.expiresAt)]);

export const expenses = pgTable("expenses", {
  sourceType: text("source_type"),
  counterparty: text("counterparty"),
  id: uuid("id").defaultRandom().primaryKey(),
  requestKey: text("request_key"),
  requestHash: text("request_hash"),
  expenseNumber: text("expense_number").notNull().unique(),
  category: text("category").default("عمومی").notNull(), // rent, utilities, marketing, transport, salary, commission, raw_materials, general
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  projectId: uuid("project_id").references(() => projects.id),
  employeeId: uuid("employee_id").references(() => employees.id),
  accountId: uuid("account_id").references(() => accounts.id),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  expenseDate: timestamp("expense_date").defaultNow().notNull(),
  dueDate: timestamp("due_date"),
  paidAmount: numeric("paid_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  paymentStatus: text("payment_status").default("unpaid").notNull(), // unpaid, partial, paid, reversed
  title: text("title").notNull(),
  description: text("description"),
  receiptImageUrl: text("receipt_image_url"),
  status: text("status").default("posted").notNull(),
  reversalOfExpenseId: uuid("reversal_of_expense_id"),
  reversalReason: text("reversal_reason"),
  reversedAt: timestamp("reversed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_expenses_request_key").on(t.requestKey)]);

// Allocation metadata only: the money movement remains the canonical payment.
export const expensePaymentAllocations = pgTable("expense_payment_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  expenseId: uuid("expense_id").notNull().references(() => expenses.id, { onDelete: "restrict" }),
  paymentId: uuid("payment_id").notNull().references(() => payments.id, { onDelete: "restrict" }),
  allocatedAmount: numeric("allocated_amount", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("uq_expense_payment_allocation").on(t.expenseId, t.paymentId),
  index("idx_expense_payment_allocation_expense").on(t.expenseId),
  index("idx_expense_payment_allocation_payment").on(t.paymentId),
]);

// Connects Atelier operational obligations to one canonical expense without
// creating another ledger or duplicating the financial amount.
export const atelierExpenseSources = pgTable("atelier_expense_sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  expenseId: uuid("expense_id").notNull().unique().references(() => expenses.id, { onDelete: "restrict" }),
  sourceType: text("source_type").notNull(), // personnel_wage, rental, direct_expense, general_expense
  sourceId: uuid("source_id").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_atelier_expense_source").on(t.sourceType, t.sourceId), index("idx_atelier_expense_source_lookup").on(t.sourceType, t.sourceId)]);

// 14. Consignments (امانی)
export const consignments = pgTable("consignments", {
  id: uuid("id").defaultRandom().primaryKey(),
  consignmentNumber: text("consignment_number").notNull().unique(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  employeeId: uuid("employee_id").references(() => employees.id),
  projectId: uuid("project_id").references(() => projects.id),
  issueDate: timestamp("issue_date").defaultNow().notNull(),
  status: text("status").default("delivered").notNull(), // delivered, partially_sold, fully_sold, returned, closed
  totalConsignedValue: numeric("total_consigned_value", { precision: 15, scale: 2 }).default("0").notNull(),
  totalSoldValue: numeric("total_sold_value", { precision: 15, scale: 2 }).default("0"),
  totalCollected: numeric("total_collected", { precision: 15, scale: 2 }).default("0"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const consignmentItems = pgTable("consignment_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  consignmentId: uuid("consignment_id").notNull().references(() => consignments.id, { onDelete: "cascade" }),
  productId: uuid("product_id").notNull().references(() => products.id),
  quantityDelivered: numeric("quantity_delivered", { precision: 15, scale: 4 }).notNull(),
  quantitySold: numeric("quantity_sold", { precision: 15, scale: 4 }).default("0").notNull(),
  quantityReturned: numeric("quantity_returned", { precision: 15, scale: 4 }).default("0").notNull(),
  unitPrice: numeric("unit_price", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 15. Alerts & Tasks & Audit Logs
export const alerts = pgTable("alerts", {
  id: uuid("id").defaultRandom().primaryKey(),
  type: text("type").notNull(), // low_stock, raw_material_shortage, overdue_invoice, health_red, commission_unpaid, margin_drop, backup_failed
  severity: text("severity").default("warning").notNull(), // info, warning, critical
  title: text("title").notNull(),
  message: text("message").notNull(),
  entityType: text("entity_type"), // customer, product, raw_material, invoice, project
  entityId: uuid("entity_id"),
  projectId: uuid("project_id").references(() => projects.id),
  status: text("status").default("new").notNull(), // new, in_review, resolved, auto_closed
  dedupKey: text("dedup_key").unique(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const tasks = pgTable("tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  description: text("description"),
  assignedEmployeeId: uuid("assigned_employee_id").references(() => employees.id),
  projectId: uuid("project_id").references(() => projects.id),
  createdById: text("created_by_id").default("system_user").notNull(),
  entityType: text("entity_type"), // customer, invoice, alert, supplier, project
  entityId: uuid("entity_id"),
  dueDate: timestamp("due_date"),
  priority: text("priority").default("medium").notNull(), // low, medium, high
  status: text("status").default("open").notNull(), // open, in_progress, done, cancelled, overdue
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const auditLogs = pgTable("audit_logs", {
  id: uuid("id").defaultRandom().primaryKey(),
  action: text("action").notNull(), // CREATE, UPDATE, DELETE, REVERSE, OFFBOARD, BACKUP, RESTORE
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id"),
  projectId: uuid("project_id").references(() => projects.id),
  parentLogId: uuid("parent_log_id"),
  userId: text("user_id").default("system_user"),
  actorEmployeeId: uuid("actor_employee_id").references(() => employees.id, { onDelete: "set null" }),
  userName: text("user_name").default("کاربر سیستم"),
  details: jsonb("details"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const backups = pgTable("backups", {
  id: uuid("id").defaultRandom().primaryKey(),
  filename: text("filename").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  checksum: text("checksum").notNull(),
  status: text("status").default("completed").notNull(), // completed, failed, restored
  backupData: jsonb("backup_data"), // Complete serialized system snapshot
  storageDriver: text("storage_driver").default("legacy").notNull(),
  storageKey: text("storage_key"),
  format: text("format").default("legacy_json").notNull(),
  formatVersion: integer("format_version").default(1).notNull(),
  sizeBytesBigint: bigint("size_bytes_bigint", { mode: "number" }),
  schemaVersion: text("schema_version"),
  gitSha: text("git_sha"),
  databaseDriver: text("database_driver"),
  createdById: uuid("created_by_id").references(() => employees.id, { onDelete: "set null" }),
  notes: text("notes"),
  failureReason: text("failure_reason"),
  verifiedAt: timestamp("verified_at"),
  metadata: jsonb("metadata"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const systemSettings = pgTable("system_settings", {
  id: text("id").primaryKey().default("main_config"),
  businessName: text("business_name").default("حکمت آتلیه"),
  taxNumber: text("tax_number"),
  economicCode: text("economic_code"),
  nationalId: text("national_id"),
  registrationNumber: text("registration_number"),
  postalCode: text("postal_code"),
  companyAddress: text("company_address"),
  companyPhone: text("company_phone"),
  taxOffice: text("tax_office"),
  taxpayerType: text("taxpayer_type").default("legal"),
  taxRateCorporate: integer("tax_rate_corporate").default(25),
  vatRate: integer("vat_rate").default(10),
  currency: text("currency").default("تومان"),
  numberFormat: text("number_format").default("fa-IR"),
  pricingRule: text("pricing_rule").default("tiered_margin"),
  healthGreenThreshold: integer("health_green_threshold").default(75),
  healthYellowThreshold: integer("health_yellow_threshold").default(50),
  mapProvider: text("map_provider").default("neshan"),
  openaiApiKey: text("openai_api_key"),
  openaiModel: text("openai_model").default("gemini-2.5-flash"),
  aiEnabled: boolean("ai_enabled").default(true),
  neshanApiKey: text("neshan_api_key"),
  autoBackupIntervalHours: integer("auto_backup_interval_hours").default(24),
  atelierConfig: jsonb("atelier_config").default({}),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// Relations declarations
export const projectsRelations = relations(projects, ({ many }) => ({
  customerMemberships: many(customerProjectMemberships),
  employeeMemberships: many(employeeProjectMemberships),
  invoices: many(invoices),
  productionBatches: many(productionBatches),
  expenses: many(expenses),
  projectProductPrices: many(projectProductPrices),
}));

export const customersRelations = relations(customers, ({ many, one }) => ({
  projectMemberships: many(customerProjectMemberships),
  invoices: many(invoices),
  healthLogs: many(customerHealthLogs),
  consignments: many(consignments),
  assignedEmployee: one(employees, {
    fields: [customers.assignedEmployeeId],
    references: [employees.id],
  }),
}));

export const employeesRelations = relations(employees, ({ many }) => ({
  projectMemberships: many(employeeProjectMemberships),
  invoices: many(invoices),
  assignedCustomers: many(customers),
  payrollRecords: many(payrollRecords),
  commissionLedgers: many(commissionLedger),
}));

export const rawMaterialsRelations = relations(rawMaterials, ({ one, many }) => ({
  supplier: one(suppliers, {
    fields: [rawMaterials.supplierId],
    references: [suppliers.id],
  }),
  priceHistory: many(rawMaterialPriceHistory),
  productRecipes: many(productRecipes),
}));

export const productsRelations = relations(products, ({ many }) => ({
  recipes: many(productRecipes),
  projectPrices: many(projectProductPrices),
  invoiceItems: many(invoiceItems),
  productionBatches: many(productionBatches),
}));

export const projectProductPricesRelations = relations(projectProductPrices, ({ one }) => ({
  project: one(projects, {
    fields: [projectProductPrices.projectId],
    references: [projects.id],
  }),
  product: one(products, {
    fields: [projectProductPrices.productId],
    references: [products.id],
  }),
}));

export const invoicesRelations = relations(invoices, ({ one, many }) => ({
  customer: one(customers, {
    fields: [invoices.customerId],
    references: [customers.id],
  }),
  project: one(projects, {
    fields: [invoices.projectId],
    references: [projects.id],
  }),
  employee: one(employees, {
    fields: [invoices.employeeId],
    references: [employees.id],
  }),
  items: many(invoiceItems),
  paymentAllocations: many(paymentAllocations),
  commissionLedgers: many(commissionLedger),
}));

export const invoiceItemsRelations = relations(invoiceItems, ({ one }) => ({
  invoice: one(invoices, {
    fields: [invoiceItems.invoiceId],
    references: [invoices.id],
  }),
  product: one(products, {
    fields: [invoiceItems.productId],
    references: [products.id],
  }),
}));

// ==========================================
// 16. HEKMAT ATELIER (حکمت آتلیه) SCHEMA
// ==========================================

// 16.1. Studio Customers
export const studioCustomers = pgTable("studio_customers", {
  id: uuid("id").defaultRandom().primaryKey(),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  customerType: text("customer_type").default("wedding").notNull(), // wedding, portrait, industrial, modeling
  groomName: text("groom_name"),
  brideName: text("bride_name"),
  contactPersonRole: text("contact_person_role"),
  anniversaryDate: timestamp("anniversary_date"),
  specialPreferences: text("special_preferences"),
  socialConsent: boolean("social_consent").default(false).notNull(),
  socialMedia: text("social_media"), // e.g. Instagram ID / Telegram handle
  referrer: text("referrer"), // معرفی دوستان، اینستاگرام، تالار، سالن زیبایی، تبلیغات و ...
  notes: text("notes"),
  vipLevel: text("vip_level").default("standard").notNull(), // standard, gold, vip
  contractFieldValues: jsonb("contract_field_values").$type<Record<string, string | boolean>>().notNull().default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.2. Studio Projects
export const studioProjects = pgTable("studio_projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  catalogItemId: uuid("catalog_item_id"),
  archivedAt: timestamp("archived_at"),
  projectNumber: text("project_number").notNull().unique(), // e.g. STU-1403-0001
  studioCustomerId: uuid("studio_customer_id").notNull().references(() => studioCustomers.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id),
  title: text("title").notNull(),
  eventType: text("event_type").default("wedding").notNull(), // wedding, engagement, formalite, industrial, birthday, portrait
  packageType: text("package_type").default("standard").notNull(), // standard, silver, gold, diamond, vip, custom
  eventDate: timestamp("event_date").notNull(),
  mainLocation: text("main_location"),
  backupLocation: text("backup_location"),
  status: text("status").default("lead").notNull(), // lead, booked, shooting, in_post_production, ready_for_review, approved, delivered, cancelled
  managerEmployeeId: uuid("manager_employee_id").references(() => employees.id),
  totalContractValue: numeric("total_contract_value", { precision: 15, scale: 2 }).default("0").notNull(),
  shootingBrief: text("shooting_brief"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_projects_core_project").on(t.projectId)]);

export const studioProjectTypes = pgTable("studio_project_types", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(),
  title: text("title").notNull(),
  active: boolean("active").default(true).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  fieldSchema: jsonb("field_schema").default([]).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.3. Studio Contracts
export const atelierOfficialTemplates = pgTable("atelier_official_templates", {
  id: text("id").primaryKey(),
  firstPage: text("first_page").notNull(),
  secondPage: text("second_page").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

export const studioContracts = pgTable("studio_contracts", {
  cancelledAt: timestamp("cancelled_at"),
  cancellationReason: text("cancellation_reason"),
  cancellationSnapshot: jsonb("cancellation_snapshot"),
  id: uuid("id").defaultRandom().primaryKey(),
  packageSnapshot: jsonb("package_snapshot"),
  contractNumber: text("contract_number").notNull().unique(), // e.g. CTR-1403-0001
  officialSerial: text("official_serial"),
  officialDetails: jsonb("official_details").$type<Record<string, string>>(),
  officialSnapshot: jsonb("official_snapshot").$type<Record<string, string>>(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id, { onDelete: "cascade" }),
  invoiceId: uuid("invoice_id").references(() => invoices.id),
  idempotencyKey: text("idempotency_key"),
  financialStatus: text("financial_status").default("draft").notNull(),
  discountAmount: numeric("discount_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  totalAmount: numeric("total_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  depositAmount: numeric("deposit_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  installmentsCount: integer("installments_count").default(1).notNull(),
  contractDate: timestamp("contract_date").defaultNow().notNull(),
  deliveryCommitmentDate: timestamp("delivery_commitment_date").notNull(),
  termsAndConditions: text("terms_and_conditions"),
  status: text("status").default("draft").notNull(), // draft, signed, in_progress, completed, cancelled
  signedDocumentUrl: text("signed_document_url"),
  projectTypeId: uuid("project_type_id").references(() => studioProjectTypes.id, { onDelete: "set null" }),
  typeMetadata: jsonb("type_metadata").default({}),
  programDate: timestamp("program_date"),
  programEndDate: timestamp("program_end_date"),
  executionLocation: text("execution_location"),
  notes: text("notes"),
  financialNotes: text("financial_notes"),
  approvedAt: timestamp("approved_at"),
  approvedById: uuid("approved_by_id").references(() => employees.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("uq_studio_contracts_invoice").on(t.invoiceId),
  uniqueIndex("uq_studio_contracts_idempotency").on(t.idempotencyKey),
  index("idx_studio_contracts_status_program_id").on(t.status, t.programDate, t.id),
]);

export const studioContractItems = pgTable("studio_contract_items", {
  id: uuid("id").defaultRandom().primaryKey(),
  contractId: uuid("contract_id").notNull().references(() => studioContracts.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  quantity: numeric("quantity", { precision: 10, scale: 2 }).default("1").notNull(),
  unitPrice: numeric("unit_price", { precision: 15, scale: 2 }).default("0").notNull(),
  notes: text("notes"),
  position: integer("position").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [index("idx_studio_contract_items_contract").on(t.contractId)]);

// 16.4. Studio Personnel (Employee & Temporary Worker)
export const studioPersonnel = pgTable("studio_personnel", {
  id: uuid("id").defaultRandom().primaryKey(),
  employeeId: uuid("employee_id").references(() => employees.id, { onDelete: "set null" }),
  personnelType: text("personnel_type").default("employee").notNull(), // employee, temporary_worker, project_based
  fullName: text("full_name").notNull(),
  mobile: text("mobile").notNull(),
  primaryRole: text("primary_role").notNull(), // photographer, videographer, drone_operator, crane_operator, editor, retoucher, director, lighting_tech, sound_engineer
  portfolioUrl: text("portfolio_url"),
  experienceYears: integer("experience_years").default(1),
  rating: numeric("rating", { precision: 3, scale: 2 }).default("5.00"),
  status: text("status").default("active").notNull(), // active, on_leave, inactive
  fixedSalary: numeric("fixed_salary", { precision: 15, scale: 2 }).default("0").notNull(),
  paymentCycle: text("payment_cycle").default("monthly"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.5. Personnel Skills
export const personnelSkills = pgTable("personnel_skills", {
  id: uuid("id").defaultRandom().primaryKey(),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "cascade" }),
  skillTitle: text("skill_title").notNull(),
  skillCategory: text("skill_category").notNull(), // shooting, directing, editing, retouch, aerial, lighting, sound
  proficiencyLevel: text("proficiency_level").default("senior").notNull(), // junior, mid, senior, master
  certified: boolean("certified").default(false),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 16.6. Personnel Salary Records
export const personnelSalaryRecords = pgTable("personnel_salary_records", {
  id: uuid("id").defaultRandom().primaryKey(),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "cascade" }),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id, { onDelete: "set null" }),
  salaryType: text("salary_type").default("per_project").notNull(), // per_project, per_hour, per_photo, percentage, fixed_salary
  rateAmount: numeric("rate_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  unitsCount: numeric("units_count", { precision: 10, scale: 2 }).default("1").notNull(),
  totalCalculated: numeric("total_calculated", { precision: 15, scale: 2 }).default("0").notNull(),
  paymentStatus: text("payment_status").default("pending").notNull(), // pending, approved, paid
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key"),
  financialStatus: text("financial_status").default("draft").notNull(),
  voidReason: text("void_reason"),
  voidedAt: timestamp("voided_at"),
  settlementDate: timestamp("settlement_date"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_salary_payment").on(t.paymentId), uniqueIndex("uq_studio_salary_idempotency").on(t.idempotencyKey)]);

export const studioPersonnelDefaultWages = pgTable("studio_personnel_default_wages", {
  id: uuid("id").defaultRandom().primaryKey(),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "cascade" }),
  workTitle: text("work_title").notNull(),
  amount: numeric("amount", { precision: 15, scale: 2 }).default("0").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_personnel_default_wage").on(t.personnelId, t.workTitle)]);

export const studioPlanningPersonnel = pgTable("studio_planning_personnel", {
  status: text("status").default("active").notNull(),
  id: uuid("id").defaultRandom().primaryKey(),
  contractItemId: uuid("contract_item_id").notNull().references(() => studioContractItems.id, { onDelete: "cascade" }),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "restrict" }),
  startsAt: timestamp("starts_at").notNull(),
  endsAt: timestamp("ends_at").notNull(),
  wageSnapshot: numeric("wage_snapshot", { precision: 15, scale: 2 }).default("0").notNull(),
  salaryRecordId: uuid("salary_record_id").references(() => personnelSalaryRecords.id, { onDelete: "set null" }),
  notes: text("notes"),
  assignedById: uuid("assigned_by_id").references(() => employees.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_planning_personnel_item_person").on(t.contractItemId, t.personnelId), index("idx_planning_personnel_time").on(t.personnelId, t.startsAt, t.endsAt)]);

// 16.7. Studio Equipment
export const studioEquipment = pgTable("studio_equipment", {
  id: uuid("id").defaultRandom().primaryKey(),
  code: text("code").notNull().unique(), // e.g. EQ-CAM-001
  title: text("title").notNull(),
  category: text("category").notNull(), // camera, lens, lighting, audio, stabilizer, drone, grip, accessory
  brand: text("brand"),
  model: text("model"),
  serialNumber: text("serial_number"),
  purchaseDate: timestamp("purchase_date"),
  purchaseCost: numeric("purchase_cost", { precision: 15, scale: 2 }).default("0"),
  currentHealthStatus: text("current_health_status").default("healthy").notNull(), // healthy, needs_service, damaged, retired
  requiresInsurance: boolean("requires_insurance").default(true),
  locationType: text("location_type").default("in_studio").notNull(), // in_studio, reserved, on_set, maintenance
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.8. Equipment Reservations
export const equipmentReservations = pgTable("equipment_reservations", {
  id: uuid("id").defaultRandom().primaryKey(),
  equipmentId: uuid("equipment_id").notNull().references(() => studioEquipment.id, { onDelete: "cascade" }),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id, { onDelete: "cascade" }),
  assignedPersonnelId: uuid("assigned_personnel_id").references(() => studioPersonnel.id, { onDelete: "set null" }),
  contractItemId: uuid("contract_item_id").references(() => studioContractItems.id, { onDelete: "cascade" }),
  studioReservationId: uuid("studio_reservation_id"),
  reservedFrom: timestamp("reserved_from").notNull(),
  reservedTo: timestamp("reserved_to").notNull(),
  status: text("status").default("reserved").notNull(), // reserved, checked_out, returned_safe, damaged, cancelled
  checkoutTime: timestamp("checkout_time"),
  checkinTime: timestamp("checkin_time"),
  conditionOnCheckout: text("condition_on_checkout"),
  conditionOnReturn: text("condition_on_return"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.9. Rental Equipment
export const rentalEquipment = pgTable("rental_equipment", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id, { onDelete: "cascade" }),
  contractItemId: uuid("contract_item_id").references(() => studioContractItems.id, { onDelete: "cascade" }),
  supplierId: uuid("supplier_id").references(() => suppliers.id, { onDelete: "set null" }),
  itemTitle: text("item_title").notNull(),
  rentalCompany: text("rental_company").notNull(),
  rentalCost: numeric("rental_cost", { precision: 15, scale: 2 }).default("0").notNull(),
  depositGuarantee: text("deposit_guarantee"),
  pickupDate: timestamp("pickup_date").notNull(),
  returnDate: timestamp("return_date").notNull(),
  expenseId: uuid("expense_id").references(() => expenses.id, { onDelete: "set null" }),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key"),
  financialStatus: text("financial_status").default("draft").notNull(),
  voidReason: text("void_reason"),
  voidedAt: timestamp("voided_at"),
  status: text("status").default("rented").notNull(), // planned, rented, returned, settled
  markedRentedAt: timestamp("marked_rented_at"),
  markedRentedById: uuid("marked_rented_by_id").references(() => employees.id, { onDelete: "set null" }),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_rental_expense").on(t.expenseId), uniqueIndex("uq_rental_idempotency").on(t.idempotencyKey)]);

// 16.10. Production Plans & Production Steps
export const studioProductionPlans = pgTable("studio_production_plans", {
  id: uuid("id").defaultRandom().primaryKey(),
  workflowTemplateId: uuid("workflow_template_id"),
  workflowSnapshot: jsonb("workflow_snapshot"),
  studioProjectId: uuid("studio_project_id").notNull().unique().references(() => studioProjects.id, { onDelete: "cascade" }),
  targetDeliveryDate: timestamp("target_delivery_date").notNull(),
  currentStage: text("current_stage").default("raw_backup").notNull(), // raw_backup, selection, retouch, video_edit, teaser, album_print, final_qc, delivered
  albumSpecs: jsonb("album_specs").default({ size: "30x60", pages: 20, paperType: "silk" }),
  storageFolderLink: text("storage_folder_link"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const studioProductionSteps = pgTable("studio_production_steps", {
  id: uuid("id").defaultRandom().primaryKey(),
  planId: uuid("plan_id").notNull().references(() => studioProductionPlans.id, { onDelete: "cascade" }),
  stepName: text("step_name").notNull(),
  assignedPersonnelId: uuid("assigned_personnel_id").references(() => studioPersonnel.id, { onDelete: "set null" }),
  deadline: timestamp("deadline"),
  status: text("status").default("pending").notNull(), // pending, in_progress, review_needed, client_rejected, approved, completed
  version: integer("version").default(1).notNull(),
  previewLink: text("preview_link"),
  feedbackNotes: text("feedback_notes"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.11. Calendar Events
export const studioCalendarEvents = pgTable("studio_calendar_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  ownerEmployeeId: uuid("owner_employee_id").references(() => employees.id, { onDelete: "set null" }),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id, { onDelete: "cascade" }),
  contractId: uuid("contract_id").references(() => studioContracts.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  eventType: text("event_type").default("shooting").notNull(), // shooting, consultation, selection_session, venue_visit, delivery, maintenance
  startTime: timestamp("start_time").notNull(),
  endTime: timestamp("end_time").notNull(),
  location: text("location"),
  assignedPersonnelIds: jsonb("assigned_personnel_ids").default([]),
  status: text("status").default("confirmed").notNull(), // tentative, confirmed, completed, postponed, cancelled
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

export const studioDailyVisits = pgTable("studio_daily_visits", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  itemSnapshot: jsonb("item_snapshot").$type<import("@/lib/dailyVisitItems").VisitItemSnapshot | null>(),
  visitDate: timestamp("visit_date").notNull(),
  price: numeric("price", { precision: 15, scale: 2 }).default("0").notNull(),
  paidAmount: numeric("paid_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  customerName: text("customer_name").notNull(),
  mobile: text("mobile").notNull(),
  customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
  invoiceId: uuid("invoice_id").unique().references(() => invoices.id, { onDelete: "restrict" }),
  idempotencyKey: text("idempotency_key").unique(),
  financialStatus: text("financial_status").default("draft").notNull(),
  status: text("status").default("active").notNull(),
  notes: text("notes"),
  createdById: uuid("created_by_id").references(() => employees.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [index("idx_studio_daily_visits_date").on(t.visitDate)]);

export const studioDailyVisitTitles = pgTable("studio_daily_visit_titles", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  mode: text("mode").default("simple").notNull(),
  defaultPrice: numeric("default_price", { precision: 15, scale: 2 }).default("0").notNull(),
  secondaryOptions: jsonb("secondary_options").$type<import("@/lib/dailyVisitItems").DailyVisitOption[]>().default([]).notNull(),
  active: boolean("active").default(true).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_daily_visit_title").on(t.title)]);

export const studioDailyVisitPersonnel = pgTable("studio_daily_visit_personnel", {
  id: uuid("id").defaultRandom().primaryKey(),
  dailyVisitId: uuid("daily_visit_id").notNull().references(() => studioDailyVisits.id, { onDelete: "restrict" }),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "restrict" }),
  personnelNameSnapshot: text("personnel_name_snapshot").notNull(),
  workTitle: text("work_title").notNull(),
  wageSnapshot: numeric("wage_snapshot", { precision: 15, scale: 2 }).default("0").notNull(),
  salaryRecordId: uuid("salary_record_id").references(() => personnelSalaryRecords.id, { onDelete: "set null" }),
  status: text("status").default("active").notNull(),
  removedAt: timestamp("removed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  uniqueIndex("uq_daily_visit_personnel_active").on(t.dailyVisitId, t.personnelId, t.workTitle),
  index("idx_daily_visit_personnel_visit").on(t.dailyVisitId),
  index("idx_daily_visit_personnel_person").on(t.personnelId),
]);

export const studioReservations = pgTable("studio_reservations", {
  ownerEmployeeId: uuid("owner_employee_id").references(() => employees.id, { onDelete: "set null" }),
  assignedPersonnelId: uuid("assigned_personnel_id").references(() => studioPersonnel.id, { onDelete: "set null" }),
  viewerEmployeeIds: jsonb("viewer_employee_ids").$type<string[]>().default([]).notNull(),
  sharedPersonnelIds: jsonb("shared_personnel_ids").$type<string[]>().default([]).notNull(),
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  reservedAt: timestamp("reserved_at").notNull(),
  reservedUntil: timestamp("reserved_until"),
  price: numeric("price", { precision: 15, scale: 2 }).default("0").notNull(),
  paidAmount: numeric("paid_amount", { precision: 15, scale: 2 }).default("0").notNull(),
  customerName: text("customer_name").notNull(),
  mobile: text("mobile").notNull(),
  customerId: uuid("customer_id").references(() => customers.id, { onDelete: "restrict" }),
  invoiceId: uuid("invoice_id").unique().references(() => invoices.id, { onDelete: "restrict" }),
  idempotencyKey: text("idempotency_key").unique(),
  financialStatus: text("financial_status").default("draft").notNull(),
  notes: text("notes"),
  status: text("status").default("pending").notNull(),
  convertedVisitId: uuid("converted_visit_id").references(() => studioDailyVisits.id, { onDelete: "restrict" }),
  completedAt: timestamp("completed_at"),
  completedById: uuid("completed_by_id").references(() => employees.id, { onDelete: "set null" }),
  createdById: uuid("created_by_id").references(() => employees.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  index("idx_studio_reservations_date_status").on(t.reservedAt, t.status),
  uniqueIndex("uq_studio_reservations_converted_visit").on(t.convertedVisitId).where(sql`${t.convertedVisitId} IS NOT NULL`),
  index("idx_studio_reservations_time_id").on(t.reservedAt, t.id),
]);

// 16.12. Studio Tasks
export const studioCustomerTasks = pgTable("studio_customer_tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioCustomerId: uuid("studio_customer_id").notNull().references(() => studioCustomers.id),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id),
  contractId: uuid("contract_id").references(() => studioContracts.id),
  title: text("title").notNull(),
  notes: text("notes"),
  dueDate: timestamp("due_date"),
  status: text("status").default("pending").notNull(),
  createdBy: uuid("created_by").references(() => employees.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [
  check("chk_customer_task_status", sql`${t.status} in ('pending', 'done', 'cancelled')`),
  index("idx_customer_tasks_customer").on(t.studioCustomerId),
]);

export const studioTasks = pgTable("studio_tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  productionStepId: uuid("production_step_id").references(() => studioProductionSteps.id),
  dependencyId: uuid("dependency_id"),
  blocker: text("blocker"),
  position: integer("position").default(0).notNull(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id, { onDelete: "cascade" }),
  assignedPersonnelId: uuid("assigned_personnel_id").references(() => studioPersonnel.id, { onDelete: "set null" }),
  title: text("title").notNull(),
  description: text("description"),
  stage: text("stage").default("pre_production").notNull(), // pre_production, shooting, post_production, delivery
  priority: text("priority").default("medium").notNull(), // low, medium, high, urgent
  status: text("status").default("open").notNull(), // open, in_progress, done, cancelled
  dueDate: timestamp("due_date"),
  completedAt: timestamp("completed_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});

// 16.13. Studio Notifications
export const studioNotifications = pgTable("studio_notifications", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").references(() => studioProjects.id, { onDelete: "cascade" }),
  recipientType: text("recipient_type").default("customer").notNull(), // customer, personnel, management
  recipientName: text("recipient_name"),
  recipientMobile: text("recipient_mobile").notNull(),
  notificationType: text("notification_type").default("shoot_reminder").notNull(), // shoot_reminder, installment_due, photo_selection, ready_for_pickup, equipment_alert
  messageText: text("message_text").notNull(),
  scheduledFor: timestamp("scheduled_for").defaultNow().notNull(),
  sentAt: timestamp("sent_at"),
  status: text("status").default("pending").notNull(), // pending, sent, failed
  providerResponse: text("provider_response"),
  conditionKey: text("condition_key"),
  payload: jsonb("payload").default({}),
  archivedAt: timestamp("archived_at"),
  archivedById: uuid("archived_by_id").references(() => employees.id, { onDelete: "set null" }),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
}, (t) => [index("idx_studio_notifications_condition").on(t.conditionKey, t.archivedAt, t.resolvedAt)]);

// 16.14. Studio Project Timelines & Change Logs (ثبت تمام رویدادها و تغییرات)
export const studioProjectTimelines = pgTable("studio_project_timelines", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id, { onDelete: "cascade" }),
  actionType: text("action_type").notNull(), // STAGE_CHANGE, CONTRACT_CREATED, CONTRACT_SIGNED, PAYMENT_RECORDED, EXPENSE_RECORDED, PERSONNEL_ASSIGNED, EQUIPMENT_RESERVED, NOTE_ADDED, PROJECT_CREATED, STATUS_UPDATED
  title: text("title").notNull(),
  description: text("description"),
  authorName: text("author_name").default("مدیر استودیو"),
  actorEmployeeId: uuid("actor_employee_id").references(() => employees.id, { onDelete: "set null" }),
  metadata: jsonb("metadata").default({}),
  createdAt: timestamp("created_at").defaultNow().notNull(),
});

// 16.15. Studio Project Payments (دریافتی‌ها و پیش‌پرداخت‌های پروژه)
export const studioNotificationReads = pgTable("studio_notification_reads", {
  notificationId: uuid("notification_id").notNull().references(() => studioNotifications.id, { onDelete: "cascade" }),
  employeeId: uuid("employee_id").notNull().references(() => employees.id, { onDelete: "cascade" }),
  readAt: timestamp("read_at").defaultNow().notNull(),
}, t => [primaryKey({ columns: [t.notificationId, t.employeeId] })]);

export const studioProjectPayments = pgTable("studio_project_payments", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id, { onDelete: "cascade" }),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key"),
  financialStatus: text("financial_status").default("draft").notNull(),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  paymentType: text("payment_type").default("deposit").notNull(), // deposit, installment_1, installment_2, settlement, extra
  paymentMethod: text("payment_method").default("card_transfer").notNull(), // card_transfer, pos, cash, cheque, online
  referenceCode: text("reference_code"),
  paidAt: timestamp("paid_at").defaultNow().notNull(),
  status: text("status").default("received").notNull(), // received, pending, verified
  notes: text("notes"),
  voidReason: text("void_reason"),
  voidedAt: timestamp("voided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_payments_core_payment").on(t.paymentId), uniqueIndex("uq_studio_payments_idempotency").on(t.idempotencyKey)]);

// 16.16. Studio Project Expenses (هزینه‌های مستقیم پروژه)
export const studioProjectExpenses = pgTable("studio_project_expenses", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id, { onDelete: "cascade" }),
  expenseId: uuid("expense_id").references(() => expenses.id, { onDelete: "set null" }),
  paymentId: uuid("payment_id").references(() => payments.id, { onDelete: "set null" }),
  accountId: uuid("account_id").references(() => accounts.id, { onDelete: "set null" }),
  idempotencyKey: text("idempotency_key"),
  financialStatus: text("financial_status").default("draft").notNull(),
  expenseCategory: text("expense_category").default("personnel").notNull(), // personnel, rental, location, printing_album, catering, transport, retouch_edit, misc
  title: text("title").notNull(),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  recipientName: text("recipient_name"),
  paidAt: timestamp("paid_at").defaultNow().notNull(),
  paymentStatus: text("payment_status").default("paid").notNull(), // paid, pending
  notes: text("notes"),
  voidReason: text("void_reason"),
  voidedAt: timestamp("voided_at"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_expenses_core_expense").on(t.expenseId), uniqueIndex("uq_studio_expenses_idempotency").on(t.idempotencyKey)]);

// ==========================================
// 17. HEKMAT ATELIER RELATIONS
// ==========================================

export const studioCustomersRelations = relations(studioCustomers, ({ one, many }) => ({
  customer: one(customers, {
    fields: [studioCustomers.customerId],
    references: [customers.id],
  }),
  projects: many(studioProjects),
}));

export const studioProjectsRelations = relations(studioProjects, ({ one, many }) => ({
  studioCustomer: one(studioCustomers, {
    fields: [studioProjects.studioCustomerId],
    references: [studioCustomers.id],
  }),
  generalProject: one(projects, {
    fields: [studioProjects.projectId],
    references: [projects.id],
  }),
  manager: one(employees, {
    fields: [studioProjects.managerEmployeeId],
    references: [employees.id],
  }),
  contracts: many(studioContracts),
  salaryRecords: many(personnelSalaryRecords),
  equipmentReservations: many(equipmentReservations),
  rentalEquipments: many(rentalEquipment),
  productionPlan: one(studioProductionPlans, {
    fields: [studioProjects.id],
    references: [studioProductionPlans.studioProjectId],
  }),
  calendarEvents: many(studioCalendarEvents),
  tasks: many(studioTasks),
  notifications: many(studioNotifications),
  timelines: many(studioProjectTimelines),
  payments: many(studioProjectPayments),
  expenses: many(studioProjectExpenses),
}));

export const studioProjectTimelinesRelations = relations(studioProjectTimelines, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioProjectTimelines.studioProjectId],
    references: [studioProjects.id],
  }),
}));

export const studioProjectPaymentsRelations = relations(studioProjectPayments, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioProjectPayments.studioProjectId],
    references: [studioProjects.id],
  }),
}));

export const studioProjectExpensesRelations = relations(studioProjectExpenses, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioProjectExpenses.studioProjectId],
    references: [studioProjects.id],
  }),
}));

export const studioContractsRelations = relations(studioContracts, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioContracts.studioProjectId],
    references: [studioProjects.id],
  }),
  invoice: one(invoices, {
    fields: [studioContracts.invoiceId],
    references: [invoices.id],
  }),
}));

export const studioPersonnelRelations = relations(studioPersonnel, ({ one, many }) => ({
  employee: one(employees, {
    fields: [studioPersonnel.employeeId],
    references: [employees.id],
  }),
  skills: many(personnelSkills),
  salaryRecords: many(personnelSalaryRecords),
  equipmentReservations: many(equipmentReservations),
  assignedSteps: many(studioProductionSteps),
  assignedTasks: many(studioTasks),
}));

export const personnelSkillsRelations = relations(personnelSkills, ({ one }) => ({
  personnel: one(studioPersonnel, {
    fields: [personnelSkills.personnelId],
    references: [studioPersonnel.id],
  }),
}));

export const personnelSalaryRecordsRelations = relations(personnelSalaryRecords, ({ one }) => ({
  personnel: one(studioPersonnel, {
    fields: [personnelSalaryRecords.personnelId],
    references: [studioPersonnel.id],
  }),
  project: one(studioProjects, {
    fields: [personnelSalaryRecords.studioProjectId],
    references: [studioProjects.id],
  }),
  payment: one(payments, {
    fields: [personnelSalaryRecords.paymentId],
    references: [payments.id],
  }),
}));

export const studioEquipmentRelations = relations(studioEquipment, ({ many }) => ({
  reservations: many(equipmentReservations),
}));

export const equipmentReservationsRelations = relations(equipmentReservations, ({ one }) => ({
  equipment: one(studioEquipment, {
    fields: [equipmentReservations.equipmentId],
    references: [studioEquipment.id],
  }),
  project: one(studioProjects, {
    fields: [equipmentReservations.studioProjectId],
    references: [studioProjects.id],
  }),
  assignedPersonnel: one(studioPersonnel, {
    fields: [equipmentReservations.assignedPersonnelId],
    references: [studioPersonnel.id],
  }),
}));

export const rentalEquipmentRelations = relations(rentalEquipment, ({ one }) => ({
  project: one(studioProjects, {
    fields: [rentalEquipment.studioProjectId],
    references: [studioProjects.id],
  }),
  supplier: one(suppliers, {
    fields: [rentalEquipment.supplierId],
    references: [suppliers.id],
  }),
  expense: one(expenses, {
    fields: [rentalEquipment.expenseId],
    references: [expenses.id],
  }),
}));

export const studioProductionPlansRelations = relations(studioProductionPlans, ({ one, many }) => ({
  project: one(studioProjects, {
    fields: [studioProductionPlans.studioProjectId],
    references: [studioProjects.id],
  }),
  steps: many(studioProductionSteps),
}));

export const studioProductionStepsRelations = relations(studioProductionSteps, ({ one }) => ({
  plan: one(studioProductionPlans, {
    fields: [studioProductionSteps.planId],
    references: [studioProductionPlans.id],
  }),
  assignedPersonnel: one(studioPersonnel, {
    fields: [studioProductionSteps.assignedPersonnelId],
    references: [studioPersonnel.id],
  }),
}));

export const studioCalendarEventsRelations = relations(studioCalendarEvents, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioCalendarEvents.studioProjectId],
    references: [studioProjects.id],
  }),
}));

export const studioTasksRelations = relations(studioTasks, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioTasks.studioProjectId],
    references: [studioProjects.id],
  }),
  assignedPersonnel: one(studioPersonnel, {
    fields: [studioTasks.assignedPersonnelId],
    references: [studioPersonnel.id],
  }),
}));

export const studioNotificationsRelations = relations(studioNotifications, ({ one }) => ({
  project: one(studioProjects, {
    fields: [studioNotifications.studioProjectId],
    references: [studioProjects.id],
  }),
}));

// Atelier product domain. Accounting remains in invoices/payments/expenses.
export const studioWorkflowTemplates = pgTable("studio_workflow_templates", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  jobType: text("job_type").notNull(),
  stages: jsonb("stages").notNull(),
  active: boolean("active").default(true).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export const studioCatalog = pgTable("studio_catalog", {
  id: uuid("id").defaultRandom().primaryKey(),
  kind: text("kind").notNull(),
  parentId: uuid("parent_id"),
  name: text("name").notNull(),
  jobType: text("job_type").notNull(),
  description: text("description"),
  basePrice: numeric("base_price", { precision: 15, scale: 2 }).default("0").notNull(),
  specifications: jsonb("specifications").default({}).notNull(),
  workflowTemplateId: uuid("workflow_template_id").references(() => studioWorkflowTemplates.id),
  active: boolean("active").default(true).notNull(),
  sortOrder: integer("sort_order").default(0).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export const studioLeads = pgTable("studio_leads", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  mobile: text("mobile").notNull(),
  source: text("source"),
  eventType: text("event_type").default("wedding").notNull(),
  desiredDate: timestamp("desired_date"),
  location: text("location"),
  budget: numeric("budget", { precision: 15, scale: 2 }),
  stage: text("stage").default("lead").notNull(),
  assignedEmployeeId: uuid("assigned_employee_id").references(() => employees.id),
  nextFollowUp: timestamp("next_follow_up"),
  lastContactAt: timestamp("last_contact_at"),
  lostReason: text("lost_reason"),
  notes: text("notes"),
  catalogItemId: uuid("catalog_item_id").references(() => studioCatalog.id),
  convertedProjectId: uuid("converted_project_id").references(() => studioProjects.id),
  consultationEventId: uuid("consultation_event_id").references(() => studioCalendarEvents.id),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export const studioDeliverables = pgTable("studio_deliverables", {
  id: uuid("id").defaultRandom().primaryKey(),
  studioProjectId: uuid("studio_project_id").notNull().references(() => studioProjects.id),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  url: text("url"),
  storageLocation: text("storage_location"),
  status: text("status").default("pending").notNull(),
  dueDate: timestamp("due_date"),
  deliveredAt: timestamp("delivered_at"),
  confirmedAt: timestamp("confirmed_at"),
  notes: text("notes"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export const studioInstallments = pgTable("studio_installments", {
  id: uuid("id").defaultRandom().primaryKey(),
  contractId: uuid("contract_id").notNull().references(() => studioContracts.id),
  title: text("title").notNull(),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  dueDate: timestamp("due_date").notNull(),
  position: integer("position").notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at").defaultNow().notNull(),
});
export const studioInstallmentAllocations = pgTable("studio_installment_allocations", {
  id: uuid("id").defaultRandom().primaryKey(),
  installmentId: uuid("installment_id").notNull().references(() => studioInstallments.id),
  studioPaymentId: uuid("studio_payment_id").notNull().references(() => studioProjectPayments.id),
  amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
  createdAt: timestamp("created_at").defaultNow().notNull(),
}, (t) => [uniqueIndex("uq_studio_installment_payment").on(t.installmentId, t.studioPaymentId)]);

// Personal appearance and administrator-selected reservation managers.
export const userAppearance = pgTable("user_appearance", {
  employeeId: uuid("employee_id").primaryKey().references(() => employees.id, { onDelete: "cascade" }),
  theme: text("theme").notNull(), accent: text("accent").notNull(),
});
export const reservationManagers = pgTable("reservation_managers", {
  reservationId: uuid("reservation_id").notNull().references(() => studioReservations.id, { onDelete: "cascade" }),
  personnelId: uuid("personnel_id").notNull().references(() => studioPersonnel.id, { onDelete: "cascade" }),
}, t => [primaryKey({ columns: [t.reservationId, t.personnelId] }), index("idx_reservation_managers_personnel").on(t.personnelId)]);
