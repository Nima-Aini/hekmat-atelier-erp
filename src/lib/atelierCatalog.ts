export type AtelierCatalogRow = {
  id: string;
  kind: string;
  name: string;
  description?: string | null;
  basePrice?: string | number | null;
  defaultPrice?: number | null;
  active?: boolean;
  itemIds?: string[];
  specifications?: unknown;
};

export type ContractItemSnapshot = {
  title: string;
  description: string;
  quantity: number;
  unitPrice: number;
  notes: string;
};

export function packageComponentIds(selectedPackage: AtelierCatalogRow): string[] {
  const specifications = selectedPackage.specifications && typeof selectedPackage.specifications === "object"
    ? selectedPackage.specifications as { itemIds?: unknown }
    : null;
  return Array.isArray(selectedPackage.itemIds)
    ? selectedPackage.itemIds
    : Array.isArray(specifications?.itemIds)
      ? specifications.itemIds.filter((id): id is string => typeof id === "string")
      : [];
}

export function expandPackageToContractItems(
  selectedPackage: AtelierCatalogRow,
  catalog: AtelierCatalogRow[],
): ContractItemSnapshot[] {
  const itemIds = packageComponentIds(selectedPackage);
  const snapshot = (item: AtelierCatalogRow): ContractItemSnapshot => ({
    title: item.name,
    description: item.description || "",
    quantity: 1,
    unitPrice: Number(item.basePrice ?? item.defaultPrice ?? 0),
    notes: 'افزوده‌شده از ' + selectedPackage.name,
  });
  if (selectedPackage.active === false || new Set(itemIds).size !== itemIds.length) return [];
  if (!itemIds.length) return [snapshot(selectedPackage)];
  const components = itemIds.map(id => catalog.find(row => row.id === id && row.kind === "service" && row.active !== false));
  return components.every(item => item !== undefined) ? components.map(snapshot) : [];
}
