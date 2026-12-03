-- ============================================================================
-- CODENUSA MULTI-TENANT SAAS POS: POSTGRESQL ROW-LEVEL SECURITY (RLS) POLICIES
-- Tahap 2 Hardening: Complete 67-Table Defense-in-Depth Tenant Isolation
-- Aman & idempoten (zero data drop, backward-compatible)
-- ============================================================================

-- 1. Pastikan role aplikasi non-superuser `codepos_app` tersedia (NOBYPASSRLS)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'codepos_app') THEN
    CREATE ROLE codepos_app NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  ELSE
    ALTER ROLE codepos_app NOSUPERUSER NOBYPASSRLS;
  END IF;

  -- Izinkan connection role aplikasi (mis. poscafe_user di VPS) melakukan SET LOCAL ROLE codepos_app
  -- di dalam interactive $transaction agar PostgreSQL FORCE RLS aktif secara deterministik.
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'poscafe_user') THEN
    GRANT codepos_app TO poscafe_user;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO codepos_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO codepos_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO codepos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO codepos_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO codepos_app;

-- Helper function terparametrisasi untuk menyetel konteks tenant per-transaksi
CREATE OR REPLACE FUNCTION set_current_tenant(p_tenant_id TEXT)
RETURNS VOID AS $$
BEGIN
  PERFORM set_config('app.current_tenant_id', p_tenant_id, true);
END;
$$ LANGUAGE plpgsql;

-- Backfill aman baris child legacy yang masih memiliki tenantId NULL dari parent-nya
UPDATE "OrderItem" oi SET "tenantId" = o."tenantId"
  FROM "Order" o WHERE oi."orderId" = o."id" AND oi."tenantId" IS NULL AND o."tenantId" IS NOT NULL;
UPDATE "RecipeItem" ri SET "tenantId" = p."tenantId"
  FROM "Product" p WHERE ri."productId" = p."id" AND ri."tenantId" IS NULL AND p."tenantId" IS NOT NULL;
UPDATE "PointLog" pl SET "tenantId" = c."tenantId"
  FROM "Customer" c WHERE pl."customerId" = c."id" AND pl."tenantId" IS NULL AND c."tenantId" IS NOT NULL;
UPDATE "PurchaseOrderItem" poi SET "tenantId" = po."tenantId"
  FROM "PurchaseOrder" po WHERE poi."poId" = po."id" AND poi."tenantId" IS NULL AND po."tenantId" IS NOT NULL;
UPDATE "WarehouseInboundItem" wii SET "tenantId" = wi."tenantId"
  FROM "WarehouseInbound" wi WHERE wii."inboundId" = wi."id" AND wii."tenantId" IS NULL AND wi."tenantId" IS NOT NULL;
UPDATE "WarehouseRequisitionItem" wri SET "tenantId" = wr."tenantId"
  FROM "WarehouseRequisition" wr WHERE wri."requisitionId" = wr."id" AND wri."tenantId" IS NULL AND wr."tenantId" IS NOT NULL;
UPDATE "WarehouseSaleItem" wsi SET "tenantId" = ws."tenantId"
  FROM "WarehouseSale" ws WHERE wsi."saleId" = ws."id" AND wsi."tenantId" IS NULL AND ws."tenantId" IS NOT NULL;
UPDATE "EmployeeLoanPayment" elp SET "tenantId" = el."tenantId"
  FROM "EmployeeLoan" el WHERE elp."loanId" = el."id" AND elp."tenantId" IS NULL AND el."tenantId" IS NOT NULL;
UPDATE "WorkOrderReturnItem" wri SET "tenantId" = wr."tenantId"
  FROM "WorkOrderReturn" wr WHERE wri."returnId" = wr."id" AND wri."tenantId" IS NULL AND wr."tenantId" IS NOT NULL;
UPDATE "WorkOrderInvoiceItem" wii SET "tenantId" = wi."tenantId"
  FROM "WorkOrderInvoice" wi WHERE wii."invoiceId" = wi."id" AND wii."tenantId" IS NULL AND wi."tenantId" IS NOT NULL;
UPDATE "SupplierInvoiceItem" sii SET "tenantId" = si."tenantId"
  FROM "SupplierInvoice" si WHERE sii."invoiceId" = si."id" AND sii."tenantId" IS NULL AND si."tenantId" IS NOT NULL;

-- Trigger otomatis untuk mengisi tenantId pada nested child insert yang lupa menyertakan tenantId
-- (Jika tenantId sudah diisi tenant lain, trigger TIDAK menimpanya sehingga RLS WITH CHECK tetap menolak!)
CREATE OR REPLACE FUNCTION auto_fill_tenant_id_from_guc()
RETURNS TRIGGER AS $$
DECLARE
  v_tenant TEXT;
BEGIN
  IF NEW."tenantId" IS NULL THEN
    v_tenant := NULLIF(current_setting('app.current_tenant_id', true), '');
    IF v_tenant IS NOT NULL AND v_tenant <> 'PLATFORM_SUPERADMIN' THEN
      NEW."tenantId" := v_tenant;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 2. Enable & Force RLS pada seluruh 64 tabel strict tenant-scoped
DO $$
DECLARE
  tbl_name TEXT;
  strict_tables TEXT[] := ARRAY[
    -- SaaS Core & Infrastructure
    'Outlet',
    'UserSession',
    'TenantPaymentConfig',
    'TenantFeature',
    'Subscription',
    'Invoice',
    'PaymentTransaction',
    'UsageRecord',
    'AuditLog',
    'TenantWhatsAppConfig',
    'WhatsAppTemplate',
    'WhatsAppLog',
    -- Cafe / POS / Inventory / Finance / HR
    'Category',
    'Product',
    'Table',
    'Reservation',
    'Customer',
    'PointLog',
    'Order',
    'OrderItem',
    'CashFlow',
    'Attendance',
    'Settings',
    'Shift',
    'Supplier',
    'Ingredient',
    'IngredientLog',
    'RecipeItem',
    'DrinkModifier',
    'PurchaseOrder',
    'PurchaseOrderItem',
    'Debt',
    'DebtPayment',
    'LeaveRequest',
    'ShiftHandover',
    'KitchenChecklist',
    'WarehouseInbound',
    'WarehouseInboundItem',
    'WarehouseRequisition',
    'WarehouseRequisitionItem',
    'OwnerFundTransaction',
    'WarehouseSale',
    'WarehouseSaleItem',
    'EmployeeLoan',
    'EmployeeLoanPayment',
    'WasteLog',
    'Voucher',
    -- Bengkel / Retail / Laundry / Rental Verticals
    'WorkOrder',
    'WorkOrderService',
    'WorkOrderPart',
    'WorkOrderReturn',
    'WorkOrderReturnItem',
    'ServiceType',
    'Vehicle',
    'MechanicProfile',
    'CommissionPayout',
    'WorkOrderInvoice',
    'WorkOrderInvoiceItem',
    'PartRequest',
    'SupplierInvoice',
    'SupplierInvoiceItem',
    'SupplierInvoicePayment',
    'ProductUOM',
    'ProductPriceTier',
    'DeliveryOrder',
    'LaundryOrder',
    'RentalOrder',
    -- HR Onboarding: Kontrak Kerja & SOP Karyawan
    'EmployeeDocumentTemplate',
    'EmployeeDocument'
  ];
BEGIN
  FOREACH tbl_name IN ARRAY strict_tables LOOP
    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = tbl_name AND column_name = 'tenantId'
    ) THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl_name);
      EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl_name);
      EXECUTE format('DROP TRIGGER IF EXISTS trg_auto_fill_tenant_id ON %I;', tbl_name);
      EXECUTE format('CREATE TRIGGER trg_auto_fill_tenant_id BEFORE INSERT ON %I FOR EACH ROW EXECUTE FUNCTION auto_fill_tenant_id_from_guc();', tbl_name);
      EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_policy ON %I;', tbl_name);

      -- Fail-closed policy: hanya PLATFORM_SUPERADMIN atau baris dengan tenantId yang cocok persis
      EXECUTE format($policy$
        CREATE POLICY tenant_isolation_policy ON %I
        FOR ALL
        USING (
          current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
          OR (
            NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
            AND "tenantId" = current_setting('app.current_tenant_id', true)
          )
        )
        WITH CHECK (
          current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
          OR (
            NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
            AND "tenantId" = current_setting('app.current_tenant_id', true)
          )
        );
      $policy$, tbl_name);
    END IF;
  END LOOP;
END $$;

-- 3. Enable & Force RLS pada 3 tabel hybrid (Role, TenantMembership, User)
DO $$
BEGIN
  -- 3a. Role: tenant dapat membaca role miliknya sendiri + role sistem global (isSystem=true, tenantId IS NULL),
  --     tetapi hanya boleh memodifikasi custom role miliknya sendiri (isSystem=false).
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'Role' AND column_name = 'tenantId') THEN
    ALTER TABLE "Role" ENABLE ROW LEVEL SECURITY;
    ALTER TABLE "Role" FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS tenant_isolation_policy ON "Role";
    CREATE POLICY tenant_isolation_policy ON "Role"
      FOR ALL
      USING (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR ("isSystem" = true AND "tenantId" IS NULL)
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND "tenantId" = current_setting('app.current_tenant_id', true)
        )
      )
      WITH CHECK (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND "tenantId" = current_setting('app.current_tenant_id', true)
          AND "isSystem" = false
        )
      );
  END IF;

  -- 3b. TenantMembership: strict per tenantId
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'TenantMembership' AND column_name = 'tenantId') THEN
    ALTER TABLE "TenantMembership" ENABLE ROW LEVEL SECURITY;
    ALTER TABLE "TenantMembership" FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS tenant_isolation_policy ON "TenantMembership";
    CREATE POLICY tenant_isolation_policy ON "TenantMembership"
      FOR ALL
      USING (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND "tenantId" = current_setting('app.current_tenant_id', true)
        )
      )
      WITH CHECK (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND "tenantId" = current_setting('app.current_tenant_id', true)
        )
      );
  END IF;

  -- 3c. User: tenant dapat melihat user yang memiliki tenantId cocok atau terdaftar lewat TenantMembership
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'User' AND column_name = 'tenantId') THEN
    ALTER TABLE "User" ENABLE ROW LEVEL SECURITY;
    ALTER TABLE "User" FORCE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS tenant_isolation_policy ON "User";
    CREATE POLICY tenant_isolation_policy ON "User"
      FOR ALL
      USING (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND (
            "tenantId" = current_setting('app.current_tenant_id', true)
            OR EXISTS (
              SELECT 1 FROM "TenantMembership" tm
              WHERE tm."userId" = "User"."id"
                AND tm."tenantId" = current_setting('app.current_tenant_id', true)
            )
          )
        )
      )
      WITH CHECK (
        current_setting('app.current_tenant_id', true) = 'PLATFORM_SUPERADMIN'
        OR (
          NULLIF(current_setting('app.current_tenant_id', true), '') IS NOT NULL
          AND "tenantId" = current_setting('app.current_tenant_id', true)
        )
      );
  END IF;
END $$;
