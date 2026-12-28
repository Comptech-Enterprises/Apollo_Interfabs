const API_URL = import.meta.env.VITE_API_BASE_URL || import.meta.env.VITE_API_URL || "/api";

export function getStoredToken(): string | null {
  return localStorage.getItem("apollo_token");
}

export function setStoredToken(token: string | null) {
  if (token) localStorage.setItem("apollo_token", token);
  else localStorage.removeItem("apollo_token");
}

export function getStoredUser(): any | null {
  const s = localStorage.getItem("apollo_user");
  if (!s) return null;
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

export function setStoredUser(user: any | null) {
  if (user) localStorage.setItem("apollo_user", JSON.stringify(user));
  else localStorage.removeItem("apollo_user");
}

export async function apiFetch<T = any>(
  endpoint: string,
  options: RequestInit & { token?: string } = {}
): Promise<T> {
  const { token, headers, ...rest } = options;
  const authToken = token || getStoredToken();

  const res = await fetch(`${API_URL}${endpoint}`, {
    headers: {
      "Content-Type": "application/json",
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      ...headers,
    },
    ...rest,
  });

  const data = await res.json().catch(() => ({}));

  if (res.status === 401 && authToken) {
    setStoredToken(null);
    setStoredUser(null);
    sessionStorage.setItem("apollo_logged_out", "1");
    window.location.href = "/";
    throw new Error("Session expired");
  }

  if (!res.ok) {
    const error: any = new Error(data.message || "An error occurred");
    error.status = res.status;
    error.fields = data.fields;
    error.data = data;
    throw error;
  }

  return data as T;
}

// Authentication
export const apiAuth = {
  login: (credentials: { username: string; password: string; totpCode?: string }) =>
    apiFetch<{
      ok: boolean;
      requires2FA?: boolean;
      token: string;
      user: { name: string; role: string; mustChangePassword: boolean; permissions?: Record<string, boolean> };
      message?: string;
    }>("/auth/login", { method: "POST", body: JSON.stringify(credentials) }),
  changePassword: (data: { currentPassword: string; newPassword: string }) =>
    apiFetch<{ ok: boolean; message: string }>("/auth/change-password", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  get2FAStatus: () => apiFetch<{ ok: boolean; enabled: boolean }>("/auth/2fa/status"),
  setup2FA: () => apiFetch<{ ok: boolean; qr: string; secret: string }>("/auth/2fa/setup", { method: "POST" }),
  verify2FA: (code: string) =>
    apiFetch<{ ok: boolean; message: string }>("/auth/2fa/verify", { method: "POST", body: JSON.stringify({ code }) }),
  disable2FA: (password: string) =>
    apiFetch<{ ok: boolean; message: string }>("/auth/2fa/disable", { method: "POST", body: JSON.stringify({ password }) }),
};

// SKUs
export const apiSkus = {
  list: (
    q?: string,
    options?: {
      signal?: AbortSignal;
      page?: number;
      limit?: number;
      type?: string;
      variant?: string;
      pattern?: string;
      status?: string;
      low?: boolean;
    }
  ) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (options?.page) params.set("page", String(options.page));
    if (options?.limit) params.set("limit", String(options.limit));
    if (options?.type) params.set("type", options.type);
    if (options?.variant) params.set("variant", options.variant);
    if (options?.pattern) params.set("pattern", options.pattern);
    if (options?.status) params.set("status", options.status);
    if (options?.low) params.set("low", "true");
    const qs = params.toString();
    return apiFetch<any>(`/skus${qs ? `?${qs}` : ""}`, { signal: options?.signal });
  },
  get: (id: string) => apiFetch<any>(`/skus/${id}`),
  facets: () => apiFetch<{ types: string[]; variants: string[]; colours: string[]; patterns: string[] }>("/skus/facets"),
  create: (data: any) => apiFetch<{ ok: boolean; message: string; sku: any }>("/skus", {
    method: "POST",
    body: JSON.stringify(data),
  }),
  update: (id: string, data: any) => apiFetch<{ ok: boolean; message: string }>(`/skus/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  }),
  toggleActive: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; message: string }>(`/skus/${id}/active`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }),
  adjustStock: (id: string, currentStock: number, sizeMtr?: number) =>
    apiFetch<{ ok: boolean; message: string }>(`/skus/${id}/stock`, {
      method: "PATCH",
      body: JSON.stringify({ currentStock, sizeMtr }),
    }),
};

// Bulk upload
export interface BulkRowError {
  row: number;
  column: string;
  message: string;
}

async function bulkDownload(endpoint: string): Promise<Blob> {
  const token = getStoredToken();
  const res = await fetch(`${API_URL}${endpoint}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.message || "Could not download the template");
  }
  return res.blob();
}

async function bulkUpload(endpoint: string, file: File) {
  const token = getStoredToken();
  const res = await fetch(`${API_URL}${endpoint}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: file,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data } as {
    status: number;
    data: { ok: boolean; message?: string; totalRows?: number; errors?: BulkRowError[]; [k: string]: any };
  };
}

export const apiBulk = {
  downloadTemplate: () => bulkDownload("/bulk/stock-template"),
  uploadStock: (file: File) => bulkUpload("/bulk/stock-upload", file),

  downloadSalesTemplate: () => bulkDownload("/bulk/sales-template"),
  uploadSales: (file: File) => bulkUpload("/bulk/sales-upload", file),

  downloadPurchaseTemplate: () => bulkDownload("/bulk/purchase-template"),
  uploadPurchases: (file: File) => bulkUpload("/bulk/purchase-upload", file),

  downloadPricingTemplate: () => bulkDownload("/bulk/pricing-template"),
  uploadPricing: (file: File) => bulkUpload("/bulk/pricing-upload", file),

  downloadModifyTemplate: () => bulkDownload("/bulk/modify-template"),
  uploadModify: (file: File) => bulkUpload("/bulk/modify-upload", file),

  downloadInventoryExport: () => bulkDownload("/bulk/export-inventory"),
};

// Stock & Sales
export const apiStock = {
  recordStockIn: (data: any) =>
    apiFetch<{ ok: boolean; message: string }>("/stock/stock-in", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  recordSale: (data: any) =>
    apiFetch<{ ok: boolean; message: string }>("/stock/sale", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  voidSale: (id: string, reason: string) =>
    apiFetch<{ ok: boolean; message: string }>("/stock/void-sale", {
      method: "POST",
      body: JSON.stringify({ id, reason }),
    }),
  voidStockIn: (id: string, reason: string) =>
    apiFetch<{ ok: boolean; message: string }>("/stock/void-stockin", {
      method: "POST",
      body: JSON.stringify({ id, reason }),
    }),
  updateQualityStatus: (id: string, qualityStatus: "APPROVED" | "REJECTED" | "PENDING", notes?: string) =>
    apiFetch<{ ok: boolean; message: string; qualityStatus: string }>(`/stock/stockin/${id}/quality`, {
      method: "PATCH",
      body: JSON.stringify({ qualityStatus, notes }),
    }),
  getSales: (params: Record<string, string | number | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") q.set(k, String(v));
    }
    const qs = q.toString();
    return apiFetch<{ rows: any[]; count: number; page: number; pages: number }>(`/stock/sales${qs ? `?${qs}` : ""}`);
  },
  getPurchases: (params: Record<string, string | number | undefined> = {}) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") q.set(k, String(v));
    }
    const qs = q.toString();
    return apiFetch<{ rows: any[]; count: number; page: number; pages: number }>(`/stock/purchases${qs ? `?${qs}` : ""}`);
  },
};

// Purchase Orders
export const apiPo = {
  list: (page = 1, status?: string) => {
    const q = new URLSearchParams({ page: String(page) });
    if (status) q.set("status", status);
    return apiFetch<{ rows: any[]; count: number; page: number; pages: number }>(`/po?${q}`);
  },
  create: (data: any) => apiFetch<{ ok: boolean; message: string }>("/po", {
    method: "POST",
    body: JSON.stringify(data),
  }),
  review: (id: string, data: { status: "APPROVED" | "REJECTED"; note?: string }) =>
    apiFetch<{ ok: boolean; message: string }>(`/po/${id}/review`, {
      method: "PATCH",
      body: JSON.stringify(data),
    }),
};

// Fabric Types
export const apiFabricTypes = {
  list: () => apiFetch<any[]>("/fabric-types"),
  listAll: () => apiFetch<any[]>("/fabric-types/all"),
  create: (name: string) =>
    apiFetch<{ ok: boolean; message: string; fabricType: any }>("/fabric-types", {
      method: "POST",
      body: JSON.stringify({ name }),
    }),
  update: (id: string, name: string) =>
    apiFetch<{ ok: boolean; message: string }>(`/fabric-types/${id}`, {
      method: "PUT",
      body: JSON.stringify({ name }),
    }),
  toggleActive: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; message: string }>(`/fabric-types/${id}/active`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }),
};

// Item Code Check
export const apiCheckItemCode = (code: string, variant = "") =>
  apiFetch<{ available: boolean; message: string }>(
    `/stock/check-item-code?code=${encodeURIComponent(code)}&variant=${encodeURIComponent(variant)}`
  );

// Notifications
export const apiNotifications = {
  list: () => apiFetch<any[]>("/notifications"),
  unreadCount: () => apiFetch<{ count: number }>("/notifications/unread-count"),
  markRead: () => apiFetch<{ ok: boolean }>("/notifications/mark-read", { method: "POST" }),
};

// Users
export const apiUsers = {
  list: () => apiFetch<any[]>("/users"),
  create: (data: any) => apiFetch<{ ok: boolean; message: string }>("/users", {
    method: "POST",
    body: JSON.stringify(data),
  }),
  resetPassword: (id: string, password: string) =>
    apiFetch<{ ok: boolean; message: string }>(`/users/${id}/reset-password`, {
      method: "POST",
      body: JSON.stringify({ password }),
    }),
  toggleActive: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; message: string }>(`/users/${id}/active`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }),
};

// Access Control
export const apiAccessControl = {
  getMyPermissions: () =>
    apiFetch<{ ok: boolean; role: string; permissions: Record<string, boolean> }>("/access-control/my-permissions"),
  getAll: () =>
    apiFetch<{
      ok: boolean;
      catalog: any[];
      defaults: Record<string, Record<string, boolean>>;
      roles: Record<string, Record<string, boolean>>;
    }>("/access-control"),
  updateRole: (role: "OWNER" | "MANAGER" | "SALES", permissions: Record<string, boolean>) =>
    apiFetch<{ ok: boolean; message: string; roles: Record<string, Record<string, boolean>> }>(
      `/access-control/${role}`,
      {
        method: "PUT",
        body: JSON.stringify({ permissions }),
      }
    ),
  reset: (role?: "OWNER" | "MANAGER" | "SALES") =>
    apiFetch<{ ok: boolean; message: string; roles: Record<string, Record<string, boolean>> }>(
      "/access-control/reset",
      {
        method: "POST",
        body: JSON.stringify(role ? { role } : {}),
      }
    ),
};

export const apiIPWhitelist = {
  list: () =>
    apiFetch<{ id: string; ip: string; label: string; active: boolean; createdAt: string }[]>("/ip-whitelist"),
  add: (ip: string, label: string) =>
    apiFetch<{ ok: boolean; message: string }>("/ip-whitelist", {
      method: "POST",
      body: JSON.stringify({ ip, label }),
    }),
  toggleActive: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean; message: string }>(`/ip-whitelist/${id}/active`, {
      method: "PATCH",
      body: JSON.stringify({ active }),
    }),
  remove: (id: string) =>
    apiFetch<{ ok: boolean; message: string }>(`/ip-whitelist/${id}`, { method: "DELETE" }),
};
