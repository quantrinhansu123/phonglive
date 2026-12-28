import { HostRevenue, VideoConfigItem, Store, AdShiftData, VideoMetric, LiveReport, Personnel, Partner, MenuPermission, Product, KolCollab, WholesaleOrder } from '../types';

const FIREBASE_URL = 'https://phonglive-26d30-default-rtdb.asia-southeast1.firebasedatabase.app';

// --- API FUNCTIONS ---

export const fetchLiveReports = async (): Promise<LiveReport[]> => {
  let reports: LiveReport[] = [];
  try {
    const response = await fetch(`${FIREBASE_URL}/live_reports.json`);
    if (response.ok) {
      const data = await response.json();
      if (data) {
        reports = Object.keys(data).map(key => ({
          ...data[key],
          id: key
        }));
      }
    }
  } catch (error) {
    console.warn("API unavailable, checking local storage...");
  }

  // Merge with Local Storage (demo mode)
  const localReports = JSON.parse(localStorage.getItem('local_live_reports') || '[]');
  return [...reports, ...localReports];
};

export const createLiveReport = async (report: Omit<LiveReport, 'id'>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/live_reports.json`, {
      method: 'POST',
      body: JSON.stringify(report),
      headers: {
        'Content-Type': 'application/json'
      }
    });

    if (!response.ok) throw new Error('API Failed');
    return await response.json();
  } catch (error) {
    console.warn("API Error, saving to local storage instead:", error);
    // Fallback: Save to Local Storage
    const localReports = JSON.parse(localStorage.getItem('local_live_reports') || '[]');
    const newReport = { ...report, id: `local_${Date.now()}` };
    localReports.push(newReport);
    localStorage.setItem('local_live_reports', JSON.stringify(localReports));
    return { name: newReport.id };
  }
};

export const updateLiveReport = async (id: string, report: Partial<LiveReport>) => {
  if (id.startsWith('local_')) {
    const localReports = JSON.parse(localStorage.getItem('local_live_reports') || '[]');
    const index = localReports.findIndex((r: LiveReport) => r.id === id);
    if (index !== -1) {
      localReports[index] = { ...localReports[index], ...report };
      localStorage.setItem('local_live_reports', JSON.stringify(localReports));
      return localReports[index];
    }
    return null;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/live_reports/${id}.json`, {
      method: 'PATCH',
      body: JSON.stringify(report),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to update live report');
    return await response.json();
  } catch (error) {
    console.error("Update failed", error);
    throw error;
  }
};

export const deleteLiveReport = async (id: string) => {
  if (id.startsWith('local_')) {
    const localReports = JSON.parse(localStorage.getItem('local_live_reports') || '[]');
    const filtered = localReports.filter((r: LiveReport) => r.id !== id);
    localStorage.setItem('local_live_reports', JSON.stringify(filtered));
    return true;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/live_reports/${id}.json`, {
      method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete live report');
    return true;
  } catch (error) {
    console.error("Delete failed", error);
    throw error;
  }
};

// --- PERSONNEL ---

export const fetchPersonnel = async (): Promise<Personnel[]> => {
  let personnel: Personnel[] = [];
  try {
    const response = await fetch(`${FIREBASE_URL}/personnel.json`);
    if (response.ok) {
      const data = await response.json();
      if (data) {
        personnel = Object.keys(data).map(key => ({ ...data[key], id: key }));
      }
    }
  } catch (error) {
    console.warn("API unavailable, checking local storage...");
  }

  // Merge with Local Storage
  const localPersonnel = JSON.parse(localStorage.getItem('local_personnel') || '[]');

  // Combine lists, preferring local adjustments if IDs conflict (simplistic merge)
  const allPersonnel = [...personnel, ...localPersonnel];

  // Remove duplicates by ID (if any)
  const uniquePersonnel = Array.from(new Map(allPersonnel.map(item => [item.id, item])).values());

  return uniquePersonnel;
};

export const createPersonnel = async (person: Omit<Personnel, 'id'>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/personnel.json`, {
      method: 'POST',
      body: JSON.stringify(person),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to create personnel');
    return await response.json();
  } catch (error) {
    console.warn("API Error, saving to local storage instead:", error);
    const localPersonnel = JSON.parse(localStorage.getItem('local_personnel') || '[]');
    const newPerson = { ...person, id: `local_p_${Date.now()}` };
    localPersonnel.push(newPerson);
    localStorage.setItem('local_personnel', JSON.stringify(localPersonnel));
    return { name: newPerson.id };
  }
};

export const updatePersonnel = async (id: string, person: Partial<Personnel>) => {
  // If it's a local ID, update locally
  if (id.startsWith('local_')) {
    const localPersonnel = JSON.parse(localStorage.getItem('local_personnel') || '[]');
    const index = localPersonnel.findIndex((p: Personnel) => p.id === id);
    if (index !== -1) {
      localPersonnel[index] = { ...localPersonnel[index], ...person };
      localStorage.setItem('local_personnel', JSON.stringify(localPersonnel));
      return localPersonnel[index];
    }
    return null;
  }

  // Try API
  try {
    const response = await fetch(`${FIREBASE_URL}/personnel/${id}.json`, {
      method: 'PATCH',
      body: JSON.stringify(person),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to update personnel');
    return await response.json();
  } catch (error) {
    console.error("Update failed", error);
    throw error;
  }
};

export const deletePersonnel = async (id: string) => {
  if (id.startsWith('local_')) {
    const localPersonnel = JSON.parse(localStorage.getItem('local_personnel') || '[]');
    const filtered = localPersonnel.filter((p: Personnel) => p.id !== id);
    localStorage.setItem('local_personnel', JSON.stringify(filtered));
    return true;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/personnel/${id}.json`, {
      method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete personnel');
    return true;
  } catch (error) {
    console.error("Delete failed", error);
    throw error;
  }
};


export const fetchVideoMetrics = async (): Promise<VideoMetric[]> => {
  try {
    const response = await fetch(`${FIREBASE_URL}/video_metrics.json`);
    if (!response.ok) throw new Error('Failed to fetch video metrics');
    const data = await response.json();
    if (!data) return [];

    return Object.keys(data).map(key => ({
      ...data[key],
      id: key
    }));
  } catch (error) {
    console.error("Error fetching video metrics:", error);
    return [];
  }
};

export const createVideoMetric = async (metric: Omit<VideoMetric, 'id'>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/video_metrics.json`, {
      method: 'POST',
      body: JSON.stringify(metric),
      headers: {
        'Content-Type': 'application/json'
      }
    });
    if (!response.ok) throw new Error('Failed to create video metric');
    return await response.json();
  } catch (error) {
    console.error("Error creating video metric:", error);
    throw error;
  }
};

export const updateVideoMetric = async (id: string, metric: Partial<VideoMetric>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/video_metrics/${id}.json`, {
      method: 'PATCH',
      body: JSON.stringify(metric),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to update video metric');
    return await response.json();
  } catch (error) {
    console.error("Update failed", error);
    throw error;
  }
};

export const deleteVideoMetric = async (id: string) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/video_metrics/${id}.json`, {
      method: 'DELETE'
    });
    if (!response.ok) throw new Error('Failed to delete video metric');
    return true;
  } catch (error) {
    console.error("Delete failed", error);
    throw error;
  }
};

// --- MOCK DATA ---


// --- STORES ---

export const fetchStores = async (): Promise<Store[]> => {
  let stores: Store[] = [];
  try {
    const response = await fetch(`${FIREBASE_URL}/stores.json`);
    if (response.ok) {
      const data = await response.json();
      if (data) {
        stores = Object.keys(data).map(key => ({
          ...data[key],
          id: key
        }));
      }
    }
  } catch (error) {
    console.warn("API unavailable, checking local storage...");
  }

  // Merge with Local Storage
  const localStores = JSON.parse(localStorage.getItem('local_stores') || '[]');
  
  // If no stores exist, seed with mock data
  if (stores.length === 0 && localStores.length === 0) {
    const seedStores = MOCK_STORES.filter(s => s.id !== 'all');
    localStorage.setItem('local_stores', JSON.stringify(seedStores));
    return seedStores;
  }

  // Merge stores and remove duplicates by id
  const allStores = [...stores, ...localStores];
  const uniqueStores = allStores.reduce((acc, store) => {
    if (!acc.find(s => s.id === store.id)) {
      acc.push(store);
    }
    return acc;
  }, [] as Store[]);

  return uniqueStores;
};

export const createStore = async (store: Omit<Store, 'id'>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/stores.json`, {
      method: 'POST',
      body: JSON.stringify(store),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to create store');
    return await response.json();
  } catch (error) {
    console.warn("API Error, saving to local storage instead:", error);
    const localStores = JSON.parse(localStorage.getItem('local_stores') || '[]');
    const newStore = { ...store, id: `local_store_${Date.now()}` };
    localStores.push(newStore);
    localStorage.setItem('local_stores', JSON.stringify(localStores));
    return { name: newStore.id };
  }
};

export const updateStore = async (id: string, store: Partial<Store>) => {
  if (id.startsWith('local_') || id.startsWith('store_')) {
    const localStores = JSON.parse(localStorage.getItem('local_stores') || '[]');
    const index = localStores.findIndex((s: Store) => s.id === id);
    if (index !== -1) {
      localStores[index] = { ...localStores[index], ...store };
      localStorage.setItem('local_stores', JSON.stringify(localStores));
      return localStores[index];
    }
    return null;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/stores/${id}.json`, {
      method: 'PATCH',
      body: JSON.stringify(store),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to update store');
    return await response.json();
  } catch (error) {
    console.error("Update failed", error);
    throw error;
  }
};

export const deleteStore = async (id: string) => {
  if (id.startsWith('local_') || id.startsWith('store_')) {
    const localStores = JSON.parse(localStorage.getItem('local_stores') || '[]');
    const filtered = localStores.filter((s: Store) => s.id !== id);
    localStorage.setItem('local_stores', JSON.stringify(filtered));
    return true;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/stores/${id}.json`, {
      method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete store');
    return true;
  } catch (error) {
    console.error("Delete failed", error);
    throw error;
  }
};

export const MOCK_STORES: Store[] = [
  { id: 'all', name: 'Tất cả cửa hàng' },
  { id: 'store1', name: 'Phong Live HCM' },
  { id: 'store2', name: 'Phong Live HN' },
  { id: 'store3', name: 'Phong Store Luxury' },
];

export const MOCK_AD_DATA: AdShiftData[] = [
  { id: '1', date: '2025-12-01', shift: 'Sáng', storeId: 'store1', gmv: 15000000, adCost: 3000000, orders: 50, viewCount: 1200 },
  { id: '2', date: '2025-12-01', shift: 'Tối', storeId: 'store1', gmv: 45000000, adCost: 8000000, orders: 150, viewCount: 5000 },
];

export const MOCK_VIDEO_METRICS: VideoMetric[] = [
  { id: 'v1', title: 'Review Áo Thun', storeId: 'store1', platform: 'TikTok', uploadDate: '2025-12-01', views: 15000, personInCharge: 'Tuấn Edit', sales: 5000000 },
  { id: 'v2', title: 'Sale 12.12', storeId: 'store1', platform: 'TikTok', uploadDate: '2025-12-02', views: 8000, personInCharge: 'Hương Cam', sales: 2000000 },
];

export const REPORT_DATES = [
  '2025-12-01', '2025-12-02', '2025-12-03', '2025-12-04', '2025-12-05', '2025-12-06', '2025-12-07'
];

export const VIDEO_CONFIG_DATA: VideoConfigItem[] = [
  { id: '1', category: 'ROI', format: 'Currency', formula: 'GMV / Chi phí QC', sourceType: 'formula' },
  { id: '2', category: 'Tỷ lệ chuyển đổi', format: '%', formula: '(Đơn hàng / Click) * 100', sourceType: 'formula' },
  { id: '3', category: 'Giá trung bình', format: 'Currency', formula: 'Nhập tay', sourceType: 'manual' },
  { id: '4', category: 'CTR (Tỷ lệ nhấp)', format: '%', formula: 'Nhập tay', sourceType: 'manual' },
  { id: '5', category: 'CPM', format: 'Currency', formula: 'Nhập tay', sourceType: 'manual' },
  { id: '6', category: 'GPM', format: '%', formula: 'Nhập tay', sourceType: 'manual' },
  { id: '7', category: 'Số lượt bán', format: 'Number', formula: 'Lấy từ excel', sourceType: 'excel' },
  { id: '8', category: 'Số người xem', format: 'Number', formula: 'Lấy từ excel', sourceType: 'excel' },
  { id: '9', category: 'Người phụ trách', format: 'Text', formula: 'Lấy từ excel', sourceType: 'excel' },
];

export const fetchLiveData = async () => {
  return null;
};

// --- PARTNERS ---

export const fetchPartners = async (): Promise<Partner[]> => {
  let partners: Partner[] = [];
  try {
    const response = await fetch(`${FIREBASE_URL}/partners.json`);
    if (response.ok) {
      const data = await response.json();
      if (data) {
        partners = Object.keys(data).map(key => ({
          ...data[key],
          id: key
        }));
      }
    }
  } catch (error) {
    console.warn("API unavailable, checking local storage...");
  }

  // Merge with Local Storage
  const localPartners = JSON.parse(localStorage.getItem('local_partners') || '[]');
  return [...partners, ...localPartners];
};

export const createPartner = async (partner: Omit<Partner, 'id'>) => {
  try {
    const response = await fetch(`${FIREBASE_URL}/partners.json`, {
      method: 'POST',
      body: JSON.stringify({
        ...partner,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      }),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to create partner');
    return await response.json();
  } catch (error) {
    console.warn("API Error, saving to local storage instead:", error);
    const localPartners = JSON.parse(localStorage.getItem('local_partners') || '[]');
    const newPartner = { 
      ...partner, 
      id: `local_partner_${Date.now()}`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };
    localPartners.push(newPartner);
    localStorage.setItem('local_partners', JSON.stringify(localPartners));
    return { name: newPartner.id };
  }
};

export const updatePartner = async (id: string, partner: Partial<Partner>) => {
  if (id.startsWith('local_')) {
    const localPartners = JSON.parse(localStorage.getItem('local_partners') || '[]');
    const index = localPartners.findIndex((p: Partner) => p.id === id);
    if (index !== -1) {
      localPartners[index] = { 
        ...localPartners[index], 
        ...partner,
        updatedAt: new Date().toISOString()
      };
      localStorage.setItem('local_partners', JSON.stringify(localPartners));
      return localPartners[index];
    }
    return null;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/partners/${id}.json`, {
      method: 'PATCH',
      body: JSON.stringify({
        ...partner,
        updatedAt: new Date().toISOString()
      }),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to update partner');
    return await response.json();
  } catch (error) {
    console.error("Update failed", error);
    throw error;
  }
};

export const deletePartner = async (id: string) => {
  if (id.startsWith('local_')) {
    const localPartners = JSON.parse(localStorage.getItem('local_partners') || '[]');
    const filtered = localPartners.filter((p: Partner) => p.id !== id);
    localStorage.setItem('local_partners', JSON.stringify(filtered));
    return true;
  }

  try {
    const response = await fetch(`${FIREBASE_URL}/partners/${id}.json`, {
      method: 'DELETE',
    });
    if (!response.ok) throw new Error('Failed to delete partner');
    return true;
  } catch (error) {
    console.error("Delete failed", error);
    throw error;
  }
};

// --- MENU PERMISSIONS ---

export const fetchMenuPermissions = async (): Promise<MenuPermission[]> => {
  let permissions: MenuPermission[] = [];
  try {
    const response = await fetch(`${FIREBASE_URL}/menu_permissions.json`);
    if (response.ok) {
      const data = await response.json();
      if (data) {
        // Firebase trả về object, cần convert thành array
        if (Array.isArray(data)) {
          permissions = data;
        } else {
          permissions = Object.keys(data).map(key => data[key]);
        }
      }
    }
  } catch (error) {
    console.warn("API unavailable, checking local storage...");
  }

  // Merge with Local Storage
  const localPermissions = JSON.parse(localStorage.getItem('local_menu_permissions') || localStorage.getItem('menuPermissions') || '[]');
  
  // Merge permissions and remove duplicates by menuId
  const allPermissions = [...permissions, ...localPermissions];
  const uniquePermissions = Array.from(
    new Map(allPermissions.map(item => [item.menuId, item])).values()
  );

  return uniquePermissions;
};

export const saveMenuPermissionsToFirebase = async (permissions: MenuPermission[]): Promise<void> => {
  try {
    // Save to Firebase (save as array)
    const response = await fetch(`${FIREBASE_URL}/menu_permissions.json`, {
      method: 'PUT',
      body: JSON.stringify(permissions),
      headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Failed to save menu permissions');
    
    // Also save to local storage as backup
    localStorage.setItem('local_menu_permissions', JSON.stringify(permissions));
    localStorage.setItem('menuPermissions', JSON.stringify(permissions));
  } catch (error) {
    console.warn("API Error, saving to local storage instead:", error);
    // Fallback: Save to Local Storage
    localStorage.setItem('local_menu_permissions', JSON.stringify(permissions));
    localStorage.setItem('menuPermissions', JSON.stringify(permissions));
    throw error; // Re-throw để permissionUtils có thể xử lý
  }
};

// --- PRODUCTS (Danh mục sản phẩm & giá vốn) ---

export const fetchProducts = async (): Promise<Product[]> => {
  const response = await fetch(`${FIREBASE_URL}/products.json`);
  if (!response.ok) throw new Error('Không tải được danh mục sản phẩm');
  const data = await response.json();
  if (!data) return [];
  return Object.keys(data)
    .map(key => ({ ...data[key], id: key }))
    .sort((a: Product, b: Product) => a.name.localeCompare(b.name, 'vi'));
};

export const createProduct = async (product: Omit<Product, 'id'>) => {
  const response = await fetch(`${FIREBASE_URL}/products.json`, {
    method: 'POST',
    body: JSON.stringify({ ...product, updatedAt: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Không lưu được sản phẩm');
  return await response.json();
};

export const updateProduct = async (id: string, product: Partial<Product>) => {
  const { id: _omit, ...rest } = product as Product;
  const response = await fetch(`${FIREBASE_URL}/products/${id}.json`, {
    method: 'PATCH',
    body: JSON.stringify({ ...rest, updatedAt: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Không cập nhật được sản phẩm');
  return await response.json();
};

export const deleteProduct = async (id: string) => {
  const response = await fetch(`${FIREBASE_URL}/products/${id}.json`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Không xóa được sản phẩm');
};


// --- TEAM BD: KOL/KOC collaborations ---

export const fetchKolCollabs = async (): Promise<KolCollab[]> => {
  const response = await fetch(`${FIREBASE_URL}/kol_collabs.json`);
  if (!response.ok) throw new Error('Không tải được dữ liệu KOL/KOC');
  const data = await response.json();
  if (!data) return [];
  return Object.keys(data).map(key => ({ ...data[key], id: key }));
};

export const createKolCollab = async (item: Omit<KolCollab, 'id'>) => {
  const now = new Date().toISOString();
  const response = await fetch(`${FIREBASE_URL}/kol_collabs.json`, {
    method: 'POST',
    body: JSON.stringify({ ...item, createdAt: now, updatedAt: now }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Không lưu được');
  return await response.json();
};

export const updateKolCollab = async (id: string, item: Partial<KolCollab>) => {
  const { id: _omit, ...rest } = item as KolCollab;
  const response = await fetch(`${FIREBASE_URL}/kol_collabs/${id}.json`, {
    method: 'PATCH',
    body: JSON.stringify({ ...rest, updatedAt: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Không cập nhật được');
  return await response.json();
};

/** Adds many KOL/KOC rows at once (Excel upload). Keys are new, so existing rows are never overwritten. */
export const createKolCollabsBulk = async (items: KolCollab[]) => {
  const stamp = Date.now().toString(36);
  const records: Record<string, unknown> = {};
  items.forEach((it, i) => {
    const { id: _omit, ...rest } = it;
    records[`x${stamp}_${String(i).padStart(5, '0')}`] = rest;
  });
  const keys = Object.keys(records);
  for (let i = 0; i < keys.length; i += 500) {
    const part: Record<string, unknown> = {};
    keys.slice(i, i + 500).forEach(k => (part[k] = records[k]));
    const res = await fetch(`${FIREBASE_URL}/kol_collabs.json`, {
      method: 'PATCH',
      body: JSON.stringify(part),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error('Lưu dữ liệu không thành công');
  }
  return keys.length;
};

/** Deletes many KOL/KOC rows by id (sets them to null in one PATCH per 500 rows). */
export const deleteKolCollabsBulk = async (ids: string[]) => {
  const list = ids.filter(Boolean);
  for (let i = 0; i < list.length; i += 500) {
    const part: Record<string, null> = {};
    list.slice(i, i + 500).forEach(id => (part[id] = null));
    const res = await fetch(`${FIREBASE_URL}/kol_collabs.json`, {
      method: 'PATCH',
      body: JSON.stringify(part),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error('Xóa không thành công');
  }
  return list.length;
};

/** Sets the report date of many rows at once (only that field changes). */
export const setKolReportDates = async (ids: string[], date: string) => {
  const list = ids.filter(Boolean);
  for (let i = 0; i < list.length; i += 500) {
    const part: Record<string, string> = {};
    list.slice(i, i + 500).forEach(id => (part[`${id}/reportDate`] = date));
    const res = await fetch(`${FIREBASE_URL}/kol_collabs.json`, {
      method: 'PATCH',
      body: JSON.stringify(part),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error('Cập nhật ngày không thành công');
  }
  return list.length;
};

export const deleteKolCollab = async (id: string) => {
  const response = await fetch(`${FIREBASE_URL}/kol_collabs/${id}.json`, { method: 'DELETE' });
  if (!response.ok) throw new Error('Không xóa được');
};

// --- PERFORMANCE REVIEWS (điểm hiệu suất quản lý chấm, theo tháng) ---
// Stored at performance_reviews/{YYYY-MM}_{personId}

export const fetchPerformanceReviews = async (month: string): Promise<Record<string, any>> => {
  const response = await fetch(`${FIREBASE_URL}/performance_reviews.json`);
  if (!response.ok) throw new Error('Không tải được điểm hiệu suất');
  const data = (await response.json()) || {};
  const out: Record<string, any> = {};
  Object.values(data).forEach((r: any) => {
    if (r && r.month === month && r.personId) out[r.personId] = r;
  });
  return out;
};

export const savePerformanceReview = async (review: { month: string; personId: string } & Record<string, any>) => {
  const key = `${review.month}_${review.personId}`.replace(/[.#$\[\]/]/g, '_');
  const response = await fetch(`${FIREBASE_URL}/performance_reviews/${key}.json`, {
    method: 'PUT',
    body: JSON.stringify({ ...review, updatedAt: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!response.ok) throw new Error('Không lưu được điểm hiệu suất');
  return await response.json();
};

// --- SHOP DATA uploaded from TikTok Shop files (orders, affiliate videos) ---
// shop_orders/{YYYY-MM}/{storeId}/{orderId_skuId}   (no buyer data)
// affiliate_videos/{YYYY-MM}/{storeId}/{period_videoId_productId}
// shop_products/{skuId} = product name
// shop_uploads/{id} = upload history

const patchInChunks = async (path: string, records: Record<string, unknown>, size = 2500) => {
  const keys = Object.keys(records);
  for (let i = 0; i < keys.length; i += size) {
    const part: Record<string, unknown> = {};
    keys.slice(i, i + size).forEach(k => (part[k] = records[k]));
    const res = await fetch(`${FIREBASE_URL}/${path}.json`, {
      method: 'PATCH',
      body: JSON.stringify(part),
      headers: { 'Content-Type': 'application/json' },
    });
    if (!res.ok) throw new Error('Lưu dữ liệu không thành công');
  }
};

export const saveShopOrders = (month: string, storeId: string, lines: Record<string, unknown>) =>
  patchInChunks(`shop_orders/${month}/${storeId}`, lines);
export const saveShopProducts = (products: Record<string, string>) => patchInChunks('shop_products', products, 5000);
export const saveAffiliateVideos = (month: string, storeId: string, videos: Record<string, unknown>) =>
  patchInChunks(`affiliate_videos/${month}/${storeId}`, videos);

/** Two date ranges (YYYY-MM-DD) share at least one day. */
export const periodsOverlap = (a: { from?: string; to?: string }, b: { from?: string; to?: string }) =>
  !!a.from && !!a.to && !!b.from && !!b.to && a.from <= b.to && b.from <= a.to;

/**
 * Daily / weekly / monthly affiliate files: a new file replaces the records of earlier files whose dates overlap it
 * (e.g. 1–14 then 1–21), and adds to files of other days (e.g. week 1 then week 2).
 */
export const replaceAffiliatePeriod = async (month: string, storeId: string, period: { from: string; to: string }, kind: 'creator' | 'video', videos: Record<string, unknown>) => {
  const old = ((await getJson(`affiliate_videos/${month}/${storeId}`)) || {}) as Record<string, any>;
  const drop: Record<string, null> = {};
  Object.entries(old).forEach(([k, v]) => {
    if (videos[k]) return;
    const sameKind = kind === 'creator' ? v?.kind === 'creator' : v?.kind !== 'creator';
    if (sameKind && periodsOverlap(v || {}, period)) drop[k] = null;
  });
  if (Object.keys(drop).length) await patchInChunks(`affiliate_videos/${month}/${storeId}`, drop);
  await patchInChunks(`affiliate_videos/${month}/${storeId}`, videos);
  return Object.keys(drop).length;
};

const getJson = async (path: string) => {
  const res = await fetch(`${FIREBASE_URL}/${path}.json`);
  if (!res.ok) throw new Error('Không tải được dữ liệu');
  return (await res.json()) || {};
};
/** Order lines of a month, grouped by store. With storeId, only that store is downloaded (a month of all stores can be ~90 MB). */
export const fetchShopOrders = async (month: string, storeId?: string): Promise<Record<string, Record<string, any>>> =>
  storeId ? { [storeId]: (await getJson(`shop_orders/${month}/${storeId}`)) || {} } : getJson(`shop_orders/${month}`);
export const fetchAffiliateVideos = async (month: string, storeId?: string): Promise<Record<string, Record<string, any>>> =>
  storeId ? { [storeId]: (await getJson(`affiliate_videos/${month}/${storeId}`)) || {} } : getJson(`affiliate_videos/${month}`);
export const fetchShopProducts = (): Promise<Record<string, string>> => getJson('shop_products');

/** Monthly totals per store (built from the order lines; see utils/shopSummary). */
export const fetchShopSummary = (month: string): Promise<Record<string, any>> => getJson(`shop_summary/${month}`);
export const saveShopSummary = async (month: string, storeId: string, summary: unknown) => {
  await fetch(`${FIREBASE_URL}/shop_summary/${month}/${storeId}.json`, {
    method: 'PUT',
    body: JSON.stringify(summary),
    headers: { 'Content-Type': 'application/json' },
  });
};

/* ---------------- Chi phí quảng cáo (ad_costs/{month}/{storeId}) ----------------
 * days/{YYYY-MM-DD} = {c: cost VND, g: GMV from ads VND, o: orders}  (Campaign overview file, whole shop)
 * camps/{campaignId} = {n, t: 'live'|'product', c, g, o, v: views, k: target handle/shop, f, to}  (campaign files)
 * Re-uploading the same file overwrites the same days / campaigns, so nothing is counted twice.
 */
export const fetchAdCosts = async (month: string): Promise<Record<string, any>> => getJson(`ad_costs/${month}`);
export const saveAdCosts = async (month: string, storeId: string, patch: Record<string, unknown>) => {
  const res = await fetch(`${FIREBASE_URL}/ad_costs/${month}/${storeId}.json`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Không lưu được chi phí quảng cáo');
};

export const deleteAdCosts = async (month: string, storeId: string) => {
  await fetch(`${FIREBASE_URL}/ad_costs/${month}/${storeId}.json`, { method: 'DELETE' });
};

/* ---------------- Chi phí cố định hàng tháng (fixed_costs/{month}) ----------------
 * items/{id} = {name, amount}, feePct = phí sàn (% doanh thu thực từ file đơn hàng) */
export const fetchFixedCosts = async (month: string): Promise<{ items?: Record<string, { name: string; amount: number }>; feePct?: number }> =>
  getJson(`fixed_costs/${month}`);
export const saveFixedCosts = async (month: string, data: { items: Record<string, { name: string; amount: number }>; feePct: number }) => {
  const res = await fetch(`${FIREBASE_URL}/fixed_costs/${month}.json`, {
    method: 'PUT',
    body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Không lưu được chi phí cố định');
};

/* ---------------- Quyết toán sàn (settlements/{month}/{storeId}), see utils/settlement ---------------- */
export const fetchSettlements = async (month: string): Promise<Record<string, any>> => getJson(`settlements/${month}`);
export const saveSettlement = async (month: string, storeId: string, data: Record<string, unknown> | null) => {
  const res = await fetch(`${FIREBASE_URL}/settlements/${month}/${storeId}.json`, {
    method: data ? 'PUT' : 'DELETE',
    body: data ? JSON.stringify(data) : undefined,
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Không lưu được quyết toán');
};

export const logShopUpload = async (entry: Record<string, unknown>) => {
  await fetch(`${FIREBASE_URL}/shop_uploads.json`, {
    method: 'POST',
    body: JSON.stringify({ ...entry, at: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
};
export const fetchShopUploads = async (): Promise<any[]> => {
  const d = await getJson('shop_uploads');
  return Object.keys(d).map(k => ({ ...d[k], id: k })).sort((a, b) => (b.at || '').localeCompare(a.at || ''));
};

/* ---------------- Báo cáo sỉ (wholesale_orders) ---------------- */
export const fetchWholesale = async (): Promise<WholesaleOrder[]> => {
  const res = await fetch(`${FIREBASE_URL}/wholesale_orders.json`);
  if (!res.ok) throw new Error('Không tải được báo cáo sỉ');
  const d = (await res.json()) || {};
  return Object.keys(d).map(k => ({ ...d[k], id: k }));
};
export const createWholesale = async (item: Omit<WholesaleOrder, 'id'>) => {
  const now = new Date().toISOString();
  const res = await fetch(`${FIREBASE_URL}/wholesale_orders.json`, {
    method: 'POST',
    body: JSON.stringify({ ...item, createdAt: now, updatedAt: now }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Không lưu được');
  return res.json();
};
export const updateWholesale = async (id: string, item: Partial<WholesaleOrder>) => {
  const { id: _omit, ...rest } = item as WholesaleOrder;
  const res = await fetch(`${FIREBASE_URL}/wholesale_orders/${id}.json`, {
    method: 'PATCH',
    body: JSON.stringify({ ...rest, updatedAt: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Không cập nhật được');
};
/** Adds many rows (Excel upload); keys are new so nothing existing is overwritten. */
export const createWholesaleBulk = async (items: WholesaleOrder[]) => {
  const stamp = Date.now().toString(36);
  const now = new Date().toISOString();
  const part: Record<string, unknown> = {};
  items.forEach((it, i) => {
    const { id: _o, ...rest } = it;
    part[`w${stamp}_${String(i).padStart(4, '0')}`] = { ...rest, createdAt: now, updatedAt: now };
  });
  const res = await fetch(`${FIREBASE_URL}/wholesale_orders.json`, {
    method: 'PATCH',
    body: JSON.stringify(part),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Lưu không thành công');
  return items.length;
};
export const deleteWholesaleBulk = async (ids: string[]) => {
  const part: Record<string, null> = {};
  ids.filter(Boolean).forEach(id => (part[id] = null));
  const res = await fetch(`${FIREBASE_URL}/wholesale_orders.json`, {
    method: 'PATCH',
    body: JSON.stringify(part),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Xóa không thành công');
};

/* Chứng từ của đơn sỉ: ảnh (đã nén) hoặc PDF lưu riêng trong wholesale_files để danh sách đơn tải nhanh. */
export const saveWholesaleFile = async (file: { data: string; name: string; type: string }) => {
  const res = await fetch(`${FIREBASE_URL}/wholesale_files.json`, {
    method: 'POST',
    body: JSON.stringify({ ...file, at: new Date().toISOString() }),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Tải ảnh lên không thành công');
  return (await res.json()).name as string;
};
export const fetchWholesaleFile = async (id: string): Promise<{ data: string; name: string; type: string } | null> => {
  const res = await fetch(`${FIREBASE_URL}/wholesale_files/${id}.json`);
  if (!res.ok) return null;
  return res.json();
};
export const deleteWholesaleFiles = async (ids: string[]) => {
  const part: Record<string, null> = {};
  ids.filter(Boolean).forEach(id => (part[id] = null));
  if (!Object.keys(part).length) return;
  await fetch(`${FIREBASE_URL}/wholesale_files.json`, {
    method: 'PATCH',
    body: JSON.stringify(part),
    headers: { 'Content-Type': 'application/json' },
  });
};

/* Ghép mã SKU của cửa hàng (file đơn hàng) với Danh mục sản phẩm: sku_map/{sku} = productId */
/** Units of the catalog product in one SKU (combo / set), sku_pack/{sku} = n */
export const fetchSkuPack = (): Promise<Record<string, number>> => getJson('sku_pack').then(d => d || {});
export const saveSkuPack = async (patch: Record<string, number | null>) => {
  const res = await fetch(`${FIREBASE_URL}/sku_pack.json`, { method: 'PATCH', body: JSON.stringify(patch), headers: { 'Content-Type': 'application/json' } });
  if (!res.ok) throw new Error('Không lưu được');
};
/** TikTok SKU id → Seller SKU, sku_seller/{skuId} = code (from the order files) */
export const fetchSkuSeller = (): Promise<Record<string, string>> => getJson('sku_seller').then(d => d || {});
export const saveSkuSeller = (patch: Record<string, string>) => patchInChunks('sku_seller', patch, 5000);
export const fetchSkuMap = (): Promise<Record<string, string>> => getJson('sku_map').then(d => d || {});
export const saveSkuMap = async (patch: Record<string, string | null>) => {
  const res = await fetch(`${FIREBASE_URL}/sku_map.json`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Lưu không thành công');
};

/* Tài khoản TikTok của chính cửa hàng (shop tự live / tự đăng video, không phải KOC): shop_accounts/{storeId} = [handle…] */
export const fetchShopAccounts = (): Promise<Record<string, string[]>> => getJson('shop_accounts').then(d => d || {});
export const saveShopAccounts = async (storeId: string, handles: string[]) => {
  const res = await fetch(`${FIREBASE_URL}/shop_accounts/${storeId}.json`, {
    method: 'PUT',
    body: JSON.stringify(handles),
    headers: { 'Content-Type': 'application/json' },
  });
  if (!res.ok) throw new Error('Lưu không thành công');
};
